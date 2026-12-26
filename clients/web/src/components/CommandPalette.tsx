import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
	Bell,
	Bot,
	ChevronLeft,
	ChevronRight,
	Clock,
	CornerDownLeft,
	FolderOpen,
	FolderPlus,
	MessageSquare,
	Network,
	Plus,
	Search,
	Settings,
	X,
	type LucideIcon,
} from "lucide-react";
import { ApiError, type NeedsYouItem, type SessionSummary } from "@anvil-agent/client-api";
import { useStore, visibleNeedsYou } from "../store.ts";
import { Kbd, cn } from "./ui.tsx";

interface PaletteItem {
	id: string;
	group: string;
	label: string;
	hint?: string;
	icon: LucideIcon;
	/** Everything a typed query is matched against, lower-cased. */
	keywords?: string;
	run: () => void;
}

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function baseName(path: string | undefined): string {
	if (path === undefined || path === "") return "";
	const parts = path.split(/[\\/]+/).filter((part) => part !== "");
	return parts[parts.length - 1] ?? "";
}

/** The executor a session's transcript records: the outside agent, or Anvil's own agent. */
function agentOf(session: SessionSummary): string {
	const model = session.model;
	if (typeof model === "object" && model !== null) {
		const record = model as { provider?: unknown; model?: unknown };
		if (record.provider === "acp" && typeof record.model === "string" && record.model !== "") return record.model;
	}
	return "Anvil agent";
}

function truncate(text: string, max = 70): string {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function needsYouLabel(item: NeedsYouItem): string {
	if (item.kind === "approval") return `Approval: ${item.tool ?? "tool call"}${item.effect ? ` (${item.effect})` : ""}`;
	if (item.kind === "ask") return `Question: ${truncate(item.question ?? item.title ?? "The run asked a question", 60)}`;
	return `${item.kind === "failed" ? "Failed" : "Finished"}: ${item.title ?? item.project ?? "run"}`;
}

/**
 * The command palette (Ctrl/Cmd+K): an empty query lists what needs you first, then running threads,
 * recent threads and recent projects; typing filters threads by title, project and agent, plus the
 * app's actions. Arrow keys move, Enter runs the highlighted entry, Escape closes and returns focus.
 */
export function CommandPalette() {
	const open = useStore((state) => state.paletteOpen);
	const setOpen = useStore((state) => state.setPaletteOpen);
	const sessions = useStore((state) => state.sessions);
	const runs = useStore((state) => state.runs);
	const needsYou = useStore((state) => state.needsYou);
	const dismissed = useStore((state) => state.needsYouDismissed);
	const projects = useStore((state) => state.projects);
	const currentProject = useStore((state) => state.currentProject);
	const serverProject = useStore((state) => state.server?.project);
	const cwd = useStore((state) => state.server?.cwd);

	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const panelRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const activeRef = useRef<HTMLButtonElement>(null);
	const listId = useId();
	const projectName = currentProject?.name ?? serverProject?.name ?? baseName(cwd) ?? "Workspace";
	const currentId = currentProject?.id ?? serverProject?.id;

	const items = useMemo<PaletteItem[]>(() => {
		const state = useStore.getState;
		const needle = query.trim().toLowerCase();
		const sorted = [...sessions].sort((left, right) => right.updatedAt - left.updatedAt);
		const running = runs.filter((run) => run.status === "running");
		const runningSessions = new Set(running.map((run) => run.sessionId).filter((id): id is string => id !== undefined));

		const threadItem = (session: SessionSummary, group: string): PaletteItem => {
			const agent = agentOf(session);
			return {
				id: `thread:${session.id}`,
				group,
				label: session.title ?? session.id,
				hint: `${projectName} · ${agent}`,
				icon: MessageSquare,
				keywords: [session.title ?? "", session.id, projectName, agent, baseName(session.cwd), session.cwd]
					.join(" ")
					.toLowerCase(),
				run: () => {
					state().setPage("chat");
					void state().openSession(session.id);
				},
			};
		};

		const actions: PaletteItem[] = [
			{
				id: "action:new",
				group: "Actions",
				label: "New thread",
				hint: "Ctrl+N",
				icon: Plus,
				keywords: "new thread session chat create start",
				run: () => {
					const s = state();
					s.setPage("chat");
					s.setNewThreadOpen(true);
				},
			},
			{
				id: "action:close-thread",
				group: "Actions",
				label: "Close thread",
				hint: "Ctrl+W",
				icon: X,
				keywords: "close thread tab remove",
				run: () => {
					const s = state();
					const active = s.conversation.sessionId;
					if (active !== undefined && s.openTabs.includes(active)) s.closeTab(active);
				},
			},
			{
				id: "action:next-thread",
				group: "Actions",
				label: "Next thread",
				hint: "Ctrl+Tab",
				icon: ChevronRight,
				keywords: "next thread tab switch cycle",
				run: () => state().cycleTab(1),
			},
			{
				id: "action:previous-thread",
				group: "Actions",
				label: "Previous thread",
				hint: "Ctrl+Shift+Tab",
				icon: ChevronLeft,
				keywords: "previous thread tab switch cycle back",
				run: () => state().cycleTab(-1),
			},
			{
				id: "action:add-project",
				group: "Actions",
				label: "Add project…",
				hint: "Open a folder or create a new project",
				icon: FolderPlus,
				keywords: "add project new folder create project repo workspace open",
				run: () => {
					const s = state();
					s.setPage("chat");
					s.setAddProjectOpen(true);
				},
			},
			{
				id: "action:project",
				group: "Actions",
				label: "Switch project…",
				hint: "Pick from recent projects or open a folder",
				icon: FolderOpen,
				keywords: "project folder open switch browse workspace repo",
				run: () => {
					const s = state();
					s.setPage("chat");
					s.requestProjectSwitcher();
				},
			},
			{
				id: "action:executor",
				group: "Actions",
				label: "Switch executor…",
				hint: "Anvil's own agent or an outside agent",
				icon: Bot,
				keywords: "executor agent model switch claude codex anvil outside",
				run: () => {
					const s = state();
					s.setPage("chat");
					window.setTimeout(() => state().openExecutorPicker(), 80);
				},
			},
			{
				id: "action:gateway",
				group: "Actions",
				label: "Open Gateway",
				hint: "Model routing console",
				icon: Network,
				keywords: "gateway models routing accounts providers console",
				run: () => state().setPage("gateway"),
			},
			{
				id: "action:automations",
				group: "Actions",
				label: "Open Automations",
				hint: "Scheduled runs",
				icon: Clock,
				keywords: "automations schedule scheduled runs cron timer",
				run: () => state().setPage("automations"),
			},
			{
				id: "action:settings",
				group: "Actions",
				label: "Open Settings",
				hint: "Ctrl+,",
				icon: Settings,
				keywords: "settings preferences options config queue follow-ups defaults",
				run: () => state().setPage("settings"),
			},
			{
				id: "action:needs",
				group: "Actions",
				label: "Open Needs you",
				hint: "Approvals, questions and finished runs",
				icon: Bell,
				keywords: "needs you inbox approvals questions bell notifications",
				run: () => {
					const s = state();
					s.setPage("chat");
					s.setNeedsYouOpen(true);
				},
			},
			{
				id: "action:composer",
				group: "Actions",
				label: "Focus composer",
				hint: "Ctrl+I",
				icon: CornerDownLeft,
				keywords: "composer input focus type message write prompt",
				run: () => {
					state().setPage("chat");
					window.setTimeout(() => document.querySelector<HTMLTextAreaElement>("[data-composer]")?.focus(), 80);
				},
			},
		];

		if (needle !== "") {
			const threads = sorted
				.map((session) => threadItem(session, "Threads"))
				.filter((item) => (item.keywords ?? "").includes(needle))
				.slice(0, 12);
			const matchedActions = actions.filter((action) => `${action.label} ${action.keywords ?? ""}`.toLowerCase().includes(needle));
			return [...threads, ...matchedActions];
		}

		const recent = sorted.filter((session) => !runningSessions.has(session.id)).slice(0, 8);
		const needsYouItems = visibleNeedsYou(needsYou, dismissed).map(
			(item): PaletteItem => ({
				id: `needs:${item.runId}:${item.id}`,
				group: "Needs you",
				label: needsYouLabel(item),
				hint: item.project ?? (item.kind === "approval" || item.kind === "ask" ? "Waiting for you" : undefined),
				icon: Bell,
				run: () => state().openNeedsYouItem(item),
			}),
		);
		const runningItems = running.map((run): PaletteItem => {
			const session = run.sessionId === undefined ? undefined : sessions.find((entry) => entry.id === run.sessionId);
			return {
				id: `run:${run.id}`,
				group: "Working now",
				label: session?.title ?? (run.prompt.trim() === "" ? run.id : truncate(run.prompt)),
				hint: "Working",
				icon: MessageSquare,
				run: () => state().openRunningRun(run.id, run.sessionId),
			};
		});
		const projectItems = projects.slice(0, 6).map(
			(project): PaletteItem => ({
				id: `project:${project.id}`,
				group: "Recent projects",
				label: project.name,
				hint: project.path,
				icon: FolderOpen,
				run: () => {
					const s = state();
					s.setPage("chat");
					if (project.id === (s.currentProject?.id ?? s.server?.project?.id)) return;
					void s.selectProject(project.id).catch((error: unknown) => {
						// A run still working shows its own banner; anything else goes to the top notice.
						if (!(error instanceof ApiError && error.status === 409)) {
							state().setNotice(error instanceof Error ? error.message : String(error));
						}
					});
				},
			}),
		);
		const listed = [...needsYouItems, ...runningItems, ...recent.map((session) => threadItem(session, "Recent threads")), ...projectItems];
		// A workspace with nothing to jump to yet still offers the actions instead of an empty list.
		return listed.length === 0 ? actions : listed;
	}, [query, sessions, runs, needsYou, dismissed, projects, projectName]);

	const current = Math.min(active, Math.max(0, items.length - 1));
	const groups = useMemo(() => {
		const result: { name: string; entries: { item: PaletteItem; index: number }[] }[] = [];
		items.forEach((item, index) => {
			const last = result.at(-1);
			if (last !== undefined && last.name === item.group) last.entries.push({ item, index });
			else result.push({ name: item.group, entries: [{ item, index }] });
		});
		return result;
	}, [items]);

	useEffect(() => {
		setActive(0);
	}, [query]);

	useEffect(() => {
		if (open) activeRef.current?.scrollIntoView({ block: "nearest" });
	}, [open, current, query]);

	// Opening moves focus into the search box; closing returns it to whatever had it before.
	useEffect(() => {
		if (!open) return;
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const previousOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		setQuery("");
		setActive(0);
		const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				useStore.getState().setPaletteOpen(false);
				return;
			}
			if (event.key !== "Tab") return;
			const root = panelRef.current;
			if (root === null) return;
			const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
				(element) => element.getClientRects().length > 0 && element.getAttribute("aria-hidden") !== "true",
			);
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (first === undefined || last === undefined) {
				event.preventDefault();
				inputRef.current?.focus();
				return;
			}
			const focused = document.activeElement;
			if (event.shiftKey && (focused === first || focused === root)) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && focused === last) {
				event.preventDefault();
				first.focus();
			} else if (focused === null || !root.contains(focused)) {
				event.preventDefault();
				first.focus();
			}
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("keydown", onKeyDown, true);
			document.body.style.overflow = previousOverflow;
			opener?.focus?.({ preventScroll: true });
		};
	}, [open]);

	if (!open) return null;

	const execute = (item: PaletteItem): void => {
		setOpen(false);
		item.run();
	};

	const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			if (items.length > 0) setActive((index) => (Math.min(index, items.length - 1) + 1) % items.length);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			if (items.length > 0) setActive((index) => (Math.min(index, items.length - 1) - 1 + items.length) % items.length);
		} else if (event.key === "Home") {
			event.preventDefault();
			setActive(0);
		} else if (event.key === "End") {
			event.preventDefault();
			setActive(Math.max(0, items.length - 1));
		} else if (event.key === "Enter") {
			if (event.nativeEvent.isComposing) return;
			event.preventDefault();
			const item = items[current];
			if (item !== undefined) execute(item);
		}
	};

	return createPortal(
		<div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[10dvh] sm:pt-[14dvh]">
			<div
				aria-hidden
				className="animate-fade-in absolute inset-0 bg-black/65 backdrop-blur-[2px]"
				onClick={() => setOpen(false)}
			/>
			<div
				ref={panelRef}
				role="dialog"
				aria-modal="true"
				aria-label="Command palette"
				tabIndex={-1}
				className="animate-pop-in relative flex max-h-[min(72dvh,560px)] w-full max-w-xl flex-col overflow-hidden rounded-dialog border border-line-strong bg-surface-1 shadow-dialog outline-none"
			>
				<div className="flex shrink-0 items-center gap-2 border-b border-line px-3.5 py-3">
					<Search className="size-4 shrink-0 text-fg-subtle" aria-hidden />
					<input
						ref={inputRef}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={onInputKeyDown}
						role="combobox"
						aria-expanded="true"
						aria-controls={listId}
						aria-autocomplete="list"
						aria-activedescendant={items[current] === undefined ? undefined : `${listId}:${items[current].id}`}
						placeholder="Search threads, projects and actions…"
						aria-label="Search threads, projects and actions"
						autoComplete="off"
						spellCheck={false}
						className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-subtle focus-visible:outline-none"
					/>
					<Kbd className="hidden sm:inline-flex">Esc</Kbd>
				</div>

				<div id={listId} role="listbox" aria-label="Command palette results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
					{items.length === 0 ? (
						<p className="px-3 py-8 text-center text-xs text-fg-subtle">
							{query.trim() === ""
								? "Nothing to jump to yet — start a thread or type an action name."
								: `No threads or actions match “${query.trim()}”.`}
						</p>
					) : (
						groups.map((group) => (
							<div key={group.name} role="group" aria-label={group.name} className="mb-1 last:mb-0">
								<p className="px-2.5 pt-2 pb-1 text-[10px] font-medium tracking-wider text-fg-subtle uppercase">{group.name}</p>
								<div className="flex flex-col gap-0.5">
									{group.entries.map(({ item, index }) => {
										const Icon = item.icon;
										const selected = index === current;
										return (
											<button
												key={item.id}
												ref={selected ? activeRef : undefined}
												id={`${listId}:${item.id}`}
												type="button"
												role="option"
												aria-selected={selected}
												onMouseEnter={() => {
													if (!selected) setActive(index);
												}}
												onClick={() => execute(item)}
												className={cn(
													"flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-accent/60",
													selected ? "bg-surface-3/80 text-fg ring-1 ring-accent/25" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
												)}
											>
												<Icon className={cn("size-4 shrink-0", selected ? "text-accent-fg" : "text-fg-subtle")} aria-hidden />
												<span className="min-w-0 flex-1">
													<span className="block truncate text-[13px] leading-5 font-medium">{item.label}</span>
													{item.hint === undefined || item.hint === "" ? null : (
														<span className="block truncate text-[11px] leading-4 text-fg-subtle" title={item.hint}>
															{item.hint}
														</span>
													)}
												</span>
												{selected ? <CornerDownLeft className="size-3.5 shrink-0 text-fg-subtle" aria-hidden /> : null}
											</button>
										);
									})}
								</div>
							</div>
						))
					)}
				</div>

				<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-surface-1/80 px-3.5 py-2 text-[11px] text-fg-subtle">
					<span className="flex items-center gap-1.5">
						<Kbd>↑</Kbd>
						<Kbd>↓</Kbd>
						navigate
					</span>
					<span className="flex items-center gap-1.5">
						<Kbd>Enter</Kbd>
						open
					</span>
					<span className="flex items-center gap-1.5">
						<Kbd>Esc</Kbd>
						close
					</span>
					<span className="ml-auto hidden font-mono text-[10px] sm:inline">Ctrl+K</span>
				</div>
			</div>
		</div>,
		document.body,
	);
}
