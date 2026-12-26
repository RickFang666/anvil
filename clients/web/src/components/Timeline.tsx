import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowRight, ChevronDown, CircleCheck, CircleDot, Hammer, ListTodo, LoaderCircle } from "lucide-react";
import type { TodoItem } from "@anvil-agent/client-api";
import { groupRows } from "../group.ts";
import { useStore } from "../store.ts";
import { RowView } from "./Rows.tsx";
import { Loading, cn } from "./ui.tsx";

const SUGGESTIONS = [
	"Explain how this project is put together",
	"Run the tests and fix what fails",
	"Review the changes on this branch",
	"Write a README for this repository",
];

/** How far from the end still counts as following it. */
const FOLLOW_SLOP = 72;

function Hero({ onPick }: { onPick: (text: string) => void }) {
	return (
		<div className="flex min-h-[55vh] flex-col items-center justify-center gap-6 text-center">
			<div className="flex size-12 items-center justify-center rounded-dialog border border-accent/30 bg-accent/10 text-accent-fg shadow-card">
				<Hammer className="size-6" aria-hidden />
			</div>
			<div className="max-w-md">
				<h2 className="text-xl font-semibold tracking-tight text-fg">What should Anvil build?</h2>
				<p className="mt-1.5 text-sm text-fg-muted">Describe a task, or start from one of these.</p>
			</div>
			<div className="grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
				{SUGGESTIONS.map((text) => (
					<button
						key={text}
						type="button"
						onClick={() => onPick(text)}
						className="group flex items-center justify-between gap-3 rounded-card border border-line bg-surface-1/80 px-3.5 py-3 text-left text-[13px] text-fg-muted shadow-card transition-colors duration-150 ease-snappy hover:border-accent/40 hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
					>
						<span>{text}</span>
						<ArrowRight
							className="size-4 shrink-0 text-fg-subtle transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-accent-fg"
							aria-hidden
						/>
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
				<div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
					{display.length === 0 ? (
						loading ? (
							<Loading label="Loading the session…" className="min-h-[55vh]" />
						) : (
							<Hero onPick={onPick} />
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
										className="pb-4"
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
					className="animate-fade-in absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-surface-2/95 px-3 py-1.5 text-xs font-medium text-fg shadow-pop backdrop-blur transition-colors hover:border-accent/50 hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
				>
					<ArrowDown className="size-3.5" aria-hidden />
					Jump to latest
				</button>
			)}
		</div>
	);
}

function TodoMark({ status }: { status: string }) {
	if (status === "completed") return <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-400" aria-hidden />;
	if (status === "in_progress") return <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-amber-400" aria-hidden />;
	return <CircleDot className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
}

/** The todo list the run keeps, as a strip above the composer. */
export function TodoStrip({ todos }: { todos: TodoItem[] }) {
	const [open, setOpen] = useState(false);
	if (todos.length === 0) return null;
	const done = todos.filter((todo) => todo.status === "completed").length;
	const active = todos.find((todo) => todo.status === "in_progress");
	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-2 sm:px-6">
			<div className="overflow-hidden rounded-card border border-line bg-surface-1/80 shadow-card">
				<button
					type="button"
					onClick={() => setOpen((value) => !value)}
					aria-expanded={open}
					className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-surface-2/60 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50"
				>
					<ListTodo className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
					<span className="shrink-0 font-medium text-fg">Todos</span>
					<span className="shrink-0 rounded-full bg-surface-3 px-1.5 py-px font-mono text-[10px] leading-4 text-fg-muted tabular-nums">
						{done}/{todos.length}
					</span>
					{active === undefined ? null : <span className="truncate text-fg-subtle">· {active.content}</span>}
					<ChevronDown
						className={cn("ml-auto size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-180")}
						aria-hidden
					/>
				</button>
				<div className="h-0.5 w-full bg-surface-3" aria-hidden>
					<div
						className="h-full bg-emerald-400/80 transition-[width] duration-300 ease-out-soft"
						style={{ width: `${todos.length === 0 ? 0 : (done / todos.length) * 100}%` }}
					/>
				</div>
				{open ? (
					<ul className="flex flex-col gap-1.5 border-t border-line/70 px-3 py-2.5 text-xs">
						{todos.map((todo, index) => (
							<li key={`${index}:${todo.content}`} className="flex items-start gap-2">
								<TodoMark status={todo.status} />
								<span className={todo.status === "completed" ? "text-fg-subtle line-through" : "text-fg"}>{todo.content}</span>
							</li>
						))}
					</ul>
				) : null}
			</div>
		</div>
	);
}
