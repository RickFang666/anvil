import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Check, ChevronsUpDown, FolderGit2, FolderOpen, FolderPlus, Trash2 } from "lucide-react";
import { ApiError, type ProjectView } from "@anvil-agent/client-api";
import { hasFolderPicker, messageOf, pickFolder } from "../hooks.ts";
import { useStore } from "../store.ts";
import { Badge, Button, ConfirmDialog, IconButton, Input, Spinner, cn } from "./ui.tsx";

/** The palette tick this switcher last answered, kept across mounts so reopening the sidebar does not reopen the popover. */
let handledSwitcherTick = 0;

function relativeTime(at: number): string {
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
	const days = Math.floor(seconds / 86_400);
	if (days === 1) return "yesterday";
	if (days < 7) return `${days}d ago`;
	return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The last segment of a path, whatever separator it uses. */
function baseName(path: string | undefined): string | undefined {
	if (path === undefined || path === "") return undefined;
	const parts = path.split(/[\\/]+/).filter((part) => part !== "");
	return parts[parts.length - 1] ?? path;
}

/**
 * The current project at the top of the sidebar: a button that opens the recent projects, lets one
 * be picked or removed, and opens another folder by path. Sessions and runs follow the picked project.
 */
export function ProjectSwitcher() {
	const projects = useStore((state) => state.projects);
	const currentProject = useStore((state) => state.currentProject);
	const cwd = useStore((state) => state.server?.cwd);
	const serverProject = useStore((state) => state.server?.project);
	const openProject = useStore((state) => state.openProject);
	const selectProject = useStore((state) => state.selectProject);
	const removeProject = useStore((state) => state.removeProject);
	const refreshProjects = useStore((state) => state.refreshProjects);
	const setAddProjectOpen = useStore((state) => state.setAddProjectOpen);
	const switcherTick = useStore((state) => state.projectSwitcherTick);

	const [open, setOpen] = useState(false);
	const [path, setPath] = useState("");
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState<string>();
	const [confirming, setConfirming] = useState<ProjectView>();

	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLSpanElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const panelId = useId();
	const inputId = useId();

	// "Open project…" in the command palette opens this popover, reopening the sidebar first when it was closed.
	useEffect(() => {
		if (switcherTick === handledSwitcherTick || switcherTick === 0) return;
		handledSwitcherTick = switcherTick;
		setError(undefined);
		setOpen(true);
		void refreshProjects();
		requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
	}, [switcherTick, refreshProjects]);

	const name = currentProject?.name ?? serverProject?.name ?? baseName(cwd) ?? "Workspace";
	const currentPath = currentProject?.path ?? serverProject?.path ?? cwd ?? "";
	const currentId = currentProject?.id ?? serverProject?.id;
	// Older servers keep no project registry: without a project from the server the switcher stays hidden.
	const known = currentProject !== undefined || serverProject !== undefined;

	// Escape closes the panel and returns focus to its button; a press anywhere else closes it too.
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			// The remove confirmation is a modal on top: its clicks are not "outside" for the panel.
			if (confirming !== undefined) return;
			const root = rootRef.current;
			if (root !== null && event.target instanceof Node && root.contains(event.target)) return;
			setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || confirming !== undefined) return;
			event.preventDefault();
			event.stopPropagation();
			setOpen(false);
			triggerRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open, confirming]);

	if (!known) return null;

	const toggle = () => {
		if (open) {
			setOpen(false);
			return;
		}
		setError(undefined);
		setOpen(true);
		void refreshProjects();
	};

	// A 409 means a run is still working and holds the workspace: the store turns it into the banner
	// above the workspace (which stays after this popover closes), so nothing is repeated here.
	const switchFailed = (caught: unknown): void => {
		if (caught instanceof ApiError && caught.status === 409) {
			setOpen(false);
			return;
		}
		setError(messageOf(caught));
	};

	const choose = async (project: ProjectView) => {
		if (busy !== undefined) return;
		if (project.id === currentId) {
			setOpen(false);
			return;
		}
		setBusy(`select:${project.id}`);
		setError(undefined);
		try {
			await selectProject(project.id);
			setOpen(false);
		} catch (caught) {
			switchFailed(caught);
		} finally {
			setBusy(undefined);
		}
	};

	const submitPath = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const target = path.trim();
		if (target === "" || busy !== undefined) return;
		setBusy("open");
		setError(undefined);
		try {
			await openProject(target);
			setPath("");
			setOpen(false);
		} catch (caught) {
			switchFailed(caught);
		} finally {
			setBusy(undefined);
		}
	};

	// On the desktop the shell's native folder picker fills the path and opens it; in a browser there is
	// no picker, so the button just puts the cursor in the path field.
	const browse = async () => {
		if (busy !== undefined) return;
		if (!hasFolderPicker()) {
			inputRef.current?.focus();
			return;
		}
		setError(undefined);
		setBusy("browse");
		try {
			const target = await pickFolder();
			if (target === undefined) return;
			setPath(target);
			await openProject(target);
			setPath("");
			setOpen(false);
		} catch (caught) {
			switchFailed(caught);
		} finally {
			setBusy(undefined);
		}
	};

	const confirmRemove = async () => {
		const target = confirming;
		if (target === undefined || busy !== undefined) return;
		setBusy(`remove:${target.id}`);
		setError(undefined);
		try {
			await removeProject(target.id);
			setConfirming(undefined);
			requestAnimationFrame(() => triggerRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true }));
		} catch (caught) {
			setConfirming(undefined);
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	return (
		<div ref={rootRef} className="relative">
			<div className="flex items-center justify-between gap-1 px-1 pb-1.5">
				<span className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">Projects</span>
				<div className="flex items-center gap-0.5">
					<span ref={triggerRef} className="inline-flex">
						<IconButton
							label="Open folder or manage projects"
							tooltip="Open a folder, remove a project or manage recent projects"
							icon={FolderOpen}
							aria-haspopup="dialog"
							aria-expanded={open}
							aria-controls={panelId}
							onClick={toggle}
						/>
					</span>
					<IconButton
						label="Add project"
						tooltip="Add project — open a folder or create a new one"
						icon={FolderPlus}
						onClick={() => {
							setOpen(false);
							setAddProjectOpen(true);
						}}
					/>
				</div>
			</div>

			<ul className="flex flex-col gap-0.5">
				{projects.map((project) => {
					const active = project.id === currentId;
					const selecting = busy === `select:${project.id}`;
					return (
						<li key={project.id}>
							<button
								type="button"
								onClick={() => void choose(project)}
								aria-current={active ? "true" : undefined}
								disabled={busy !== undefined}
								title={project.path}
								className={cn(
									"flex w-full min-w-0 items-center gap-2 rounded-control px-2 py-1.5 text-left text-[13px] transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-60",
									active
										? "bg-surface-3/80 font-medium text-fg shadow-card ring-1 ring-accent/25"
										: "text-fg-muted hover:bg-surface-2 hover:text-fg",
								)}
							>
								{selecting ? (
									<Spinner className="size-3.5 shrink-0" />
								) : (
									<FolderGit2
										className={cn("size-3.5 shrink-0", active ? "text-accent-fg" : "text-fg-subtle")}
										aria-hidden
									/>
								)}
								<span className="min-w-0 flex-1 truncate">{project.name}</span>
								{active ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" /> : null}
							</button>
						</li>
					);
				})}
			</ul>

			{open ? (
				<div
					id={panelId}
					role="dialog"
					aria-label="Switch project"
					tabIndex={-1}
					className="animate-pop-in absolute inset-x-0 top-full z-20 mt-1.5 flex max-h-[min(70dvh,460px)] flex-col overflow-hidden rounded-card border border-line-strong bg-surface-1 shadow-pop outline-none"
				>
					<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
						<p className="px-2 pt-1.5 pb-1.5 text-[10px] font-medium tracking-wider text-fg-subtle uppercase">Recent projects</p>
						{projects.length === 0 ? (
							<p className="px-2 pb-2 text-xs leading-relaxed text-fg-subtle">
								No recent projects yet. Open a folder below, or create a new project.
							</p>
						) : (
							<ul className="flex flex-col gap-0.5">
								{projects.map((project) => {
									const active = project.id === currentId;
									const selecting = busy === `select:${project.id}`;
									return (
										<li key={project.id} className="flex min-w-0 items-center gap-0.5">
											<button
												type="button"
												onClick={() => void choose(project)}
												aria-current={active ? "true" : undefined}
												disabled={busy !== undefined}
												title={project.path}
												className={cn(
													"group flex min-w-0 flex-1 items-start gap-2 rounded-control px-2 py-1.5 text-left transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-60",
													active
														? "bg-surface-3/80 text-fg shadow-card ring-1 ring-accent/25"
														: "text-fg-muted hover:bg-surface-2 hover:text-fg",
												)}
											>
												{selecting ? (
													<Spinner className="mt-0.5 size-3.5" />
												) : active ? (
													<Check className="mt-0.5 size-3.5 shrink-0 text-accent-fg" aria-hidden />
												) : (
													<FolderGit2 className="mt-0.5 size-3.5 shrink-0 text-fg-subtle group-hover:text-fg-muted" aria-hidden />
												)}
												<span className="min-w-0 flex-1">
													<span className="flex min-w-0 items-center gap-1.5">
														<span className="min-w-0 truncate text-[13px] leading-5 font-medium">{project.name}</span>
														{active ? (
															<Badge tone="accent" size="xs">
																current
															</Badge>
														) : null}
													</span>
													<span className="block truncate font-mono text-[11px] leading-4 text-fg-subtle">
														{project.path}
													</span>
													<span
														className="block truncate text-[11px] leading-4 text-fg-subtle"
														title={new Date(project.lastOpenedAt).toLocaleString()}
													>
														{relativeTime(project.lastOpenedAt)}
													</span>
												</span>
											</button>
											{active ? null : (
												<IconButton
													label={`Remove ${project.name} from recent projects`}
													tooltip="Remove from recent projects"
													icon={Trash2}
													variant="ghost"
													size="sm"
													disabled={busy !== undefined}
													onClick={() => {
														setError(undefined);
														setConfirming(project);
													}}
													className="text-fg-subtle hover:text-red-300"
												/>
											)}
										</li>
									);
								})}
							</ul>
						)}
					</div>

					<form onSubmit={(event) => void submitPath(event)} className="shrink-0 border-t border-line bg-surface-1 p-2.5">
						<label htmlFor={inputId} className="text-[11px] font-medium text-fg-muted">
							Open folder…
						</label>
						<div className="mt-1.5 flex flex-col gap-1.5">
							<Input
								ref={inputRef}
								id={inputId}
								value={path}
								onChange={(event) => setPath(event.target.value)}
								placeholder={"D:\\work\\my-app"}
								aria-label="Folder path"
								autoComplete="off"
								spellCheck={false}
								disabled={busy !== undefined}
								className="font-mono"
							/>
							<div className="flex items-center gap-1.5">
								<Button
									variant="secondary"
									size="sm"
									icon={FolderOpen}
									onClick={() => void browse()}
									loading={busy === "browse"}
									disabled={busy !== undefined}
									title="Pick a folder — opens the system folder picker on desktop, or puts the cursor in the path field in a browser"
								>
									Browse…
								</Button>
								<Button
									type="submit"
									variant="primary"
									size="sm"
									loading={busy === "open"}
									disabled={path.trim() === "" || busy !== undefined}
									className="ml-auto"
								>
									{busy === "open" ? "Opening…" : "Open"}
								</Button>
							</div>
						</div>
						{error === undefined ? null : (
							<p role="alert" className="mt-1.5 text-[11px] leading-snug break-words text-red-300">
								{error}
							</p>
						)}
						<div className="mt-2 flex items-center justify-between gap-2 border-t border-line/70 pt-2">
							<span className="text-[11px] text-fg-subtle">Starting something new?</span>
							<Button
								variant="ghost"
								size="xs"
								icon={FolderPlus}
								onClick={() => {
									setOpen(false);
									setAddProjectOpen(true);
								}}
								title="Create a new project folder — with a git repository unless unticked"
							>
								New project…
							</Button>
						</div>
					</form>
				</div>
			) : null}

			<ConfirmDialog
				open={confirming !== undefined}
				title="Remove project?"
				description={
					confirming === undefined
						? undefined
						: `“${confirming.name}” will be removed from recent projects. Its files are not touched.`
				}
				confirmLabel="Remove"
				busy={busy !== undefined && busy.startsWith("remove:")}
				onConfirm={() => void confirmRemove()}
				onCancel={() => {
					if (busy === undefined) setConfirming(undefined);
				}}
			/>
		</div>
	);
}
