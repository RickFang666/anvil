import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { FolderGit2, FolderOpen, FolderPlus } from "lucide-react";
import { ApiError } from "@anvil-agent/client-api";
import { hasFolderPicker, messageOf, parentDir, pickFolder } from "../hooks.ts";
import { useStore } from "../store.ts";
import { Button, Field, Input, Modal, Segmented } from "./ui.tsx";

type Mode = "open" | "new";

const MODES = [
	{ id: "open" as const, label: "Open folder", icon: FolderOpen },
	{ id: "new" as const, label: "New project", icon: FolderPlus },
];

/** Joins a folder and a name the way the platform in `parent` writes paths. */
function joinPath(parent: string, name: string): string {
	const clean = parent.replace(/[\\/]+$/, "");
	const sep = clean.includes("\\") || /^[A-Za-z]:/.test(clean) || !clean.includes("/") ? "\\" : "/";
	return `${clean}${sep}${name}`;
}

/** A quick client-side check so an obviously bad name never reaches the server. */
function nameProblem(name: string): string | undefined {
	const trimmed = name.trim();
	if (trimmed === "") return "Give the project a name.";
	if (trimmed === "." || trimmed === "..") return "That name is reserved.";
	if (/[\\/]/.test(trimmed)) return "The name cannot contain slashes — put the folder in the location instead.";
	return undefined;
}

/**
 * The Add project dialog: open a folder that already exists, or create a new project folder (with
 * a git repository unless unticked). Both switch the workspace to the new project on success.
 */
export function AddProjectDialog() {
	const open = useStore((state) => state.addProjectOpen);
	const setOpen = useStore((state) => state.setAddProjectOpen);
	const openProject = useStore((state) => state.openProject);
	const createProject = useStore((state) => state.createProject);
	const currentProject = useStore((state) => state.currentProject);
	const server = useStore((state) => state.server);

	const [mode, setMode] = useState<Mode>("open");
	const [path, setPath] = useState("");
	const [name, setName] = useState("");
	const [parent, setParent] = useState("");
	const [git, setGit] = useState(true);
	const [busy, setBusy] = useState<"open" | "browse" | "create" | "browse-parent">();
	const [error, setError] = useState<string>();

	const pathRef = useRef<HTMLInputElement>(null);
	const nameRef = useRef<HTMLInputElement>(null);
	const parentRef = useRef<HTMLInputElement>(null);
	const wasOpen = useRef(false);
	const pathId = useId();
	const nameId = useId();
	const parentId = useId();
	const gitId = useId();
	const openFormId = useId();
	const newFormId = useId();

	const currentPath = currentProject?.path ?? server?.cwd ?? "";
	const picker = hasFolderPicker();

	// Opening starts clean; the location defaults to the folder holding the current project.
	useEffect(() => {
		if (!open) {
			wasOpen.current = false;
			return;
		}
		if (wasOpen.current) return;
		wasOpen.current = true;
		setMode("open");
		setError(undefined);
		setBusy(undefined);
		setParent(parentDir(currentPath));
	}, [open, currentPath]);

	const close = () => {
		useStore.setState({ newThreadAfterAddProject: false });
		if (busy === undefined) setOpen(false);
	};

	// A project added from the New thread dialog hands back to it, now on the new project.
	const finish = (returnToThread: boolean) => {
		setOpen(false);
		if (returnToThread) useStore.setState({ newThreadOpen: true });
	};

	const switchMode = (next: Mode) => {
		setMode(next);
		setError(undefined);
		requestAnimationFrame(() => {
			if (next === "open") pathRef.current?.focus({ preventScroll: true });
			else nameRef.current?.focus({ preventScroll: true });
		});
	};

	const browse = async (target: "path" | "parent") => {
		if (busy !== undefined) return;
		if (!picker) {
			(target === "path" ? pathRef : parentRef).current?.focus();
			return;
		}
		setError(undefined);
		setBusy(target === "path" ? "browse" : "browse-parent");
		try {
			const picked = await pickFolder();
			if (picked === undefined) return;
			if (target === "path") setPath(picked);
			else setParent(picked);
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	const submitOpen = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const target = path.trim();
		if (target === "" || busy !== undefined) return;
		setBusy("open");
		setError(undefined);
		const returnToThread = useStore.getState().newThreadAfterAddProject;
		try {
			await openProject(target);
			setPath("");
			finish(returnToThread);
		} catch (caught) {
			// A run still working shows the workspace banner with ways out; nothing to repeat here.
			if (caught instanceof ApiError && caught.status === 409) {
				finish(false);
				return;
			}
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	const submitNew = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (busy !== undefined) return;
		const problem = nameProblem(name);
		if (problem !== undefined) {
			setError(problem);
			nameRef.current?.focus();
			return;
		}
		if (parent.trim() === "") {
			setError("Choose where the project folder goes.");
			return;
		}
		setBusy("create");
		setError(undefined);
		const returnToThread = useStore.getState().newThreadAfterAddProject;
		try {
			await createProject({ parent: parent.trim(), name: name.trim(), git });
			setName("");
			finish(returnToThread);
		} catch (caught) {
			const message = messageOf(caught);
			if (caught instanceof ApiError && caught.status === 409 && /run is still active/i.test(message)) {
				finish(false);
				return;
			}
			setError(message);
		} finally {
			setBusy(undefined);
		}
	};

	const trimmedName = name.trim();
	const preview = trimmedName !== "" && parent.trim() !== "" ? joinPath(parent.trim(), trimmedName) : undefined;

	return (
		<Modal
			open={open}
			onClose={close}
			title="Add project"
			description="Open a folder you already work in, or create a new project folder."
			size="md"
			busy={busy !== undefined}
			footer={
				mode === "open" ? (
					<>
						<Button variant="ghost" size="sm" onClick={close} disabled={busy !== undefined}>
							Cancel
						</Button>
						<Button
							type="submit"
							form={openFormId}
							variant="primary"
							size="sm"
							icon={FolderGit2}
							loading={busy === "open"}
							disabled={path.trim() === "" || busy !== undefined}
						>
							{busy === "open" ? "Opening…" : "Open project"}
						</Button>
					</>
				) : (
					<>
						<Button variant="ghost" size="sm" onClick={close} disabled={busy !== undefined}>
							Cancel
						</Button>
						<Button
							type="submit"
							form={newFormId}
							variant="primary"
							size="sm"
							icon={FolderPlus}
							loading={busy === "create"}
							disabled={trimmedName === "" || parent.trim() === "" || busy !== undefined}
						>
							{busy === "create" ? "Creating…" : "Create project"}
						</Button>
					</>
				)
			}
		>
			<div className="flex flex-col gap-4">
				<Segmented options={MODES} value={mode} onChange={switchMode} ariaLabel="How to add the project" className="self-start" />

				{mode === "open" ? (
					<form id={openFormId} onSubmit={(event) => void submitOpen(event)} className="flex flex-col gap-3">
						<Field
							label="Folder path"
							htmlFor={pathId}
							hint="Any folder Anvil should work in. A git repository is recommended — it enables worktrees, diffs and checkpoints."
						>
							<div className="flex items-center gap-1.5">
								<Input
									ref={pathRef}
									id={pathId}
									data-autofocus
									value={path}
									onChange={(event) => setPath(event.target.value)}
									placeholder={"D:\\work\\my-app"}
									autoComplete="off"
									spellCheck={false}
									disabled={busy !== undefined}
									className="font-mono"
								/>
								<Button
									variant="secondary"
									size="sm"
									icon={FolderOpen}
									onClick={() => void browse("path")}
									loading={busy === "browse"}
									disabled={busy !== undefined}
									title={
										picker
											? "Pick a folder with the system folder picker"
											: "The system folder picker is available in the desktop app — type the path here"
									}
								>
									Browse…
								</Button>
							</div>
						</Field>
					</form>
				) : (
					<form id={newFormId} onSubmit={(event) => void submitNew(event)} className="flex flex-col gap-3">
						<Field label="Name" htmlFor={nameId} hint="The folder is created with this name.">
							<Input
								ref={nameRef}
								id={nameId}
								data-autofocus
								value={name}
								onChange={(event) => setName(event.target.value)}
								placeholder="my-app"
								autoComplete="off"
								spellCheck={false}
								disabled={busy !== undefined}
							/>
						</Field>
						<Field label="Location" htmlFor={parentId} hint="The new folder is created inside this folder.">
							<div className="flex items-center gap-1.5">
								<Input
									ref={parentRef}
									id={parentId}
									value={parent}
									onChange={(event) => setParent(event.target.value)}
									placeholder={"D:\\work"}
									autoComplete="off"
									spellCheck={false}
									disabled={busy !== undefined}
									className="font-mono"
								/>
								<Button
									variant="secondary"
									size="sm"
									icon={FolderOpen}
									onClick={() => void browse("parent")}
									loading={busy === "browse-parent"}
									disabled={busy !== undefined}
									title={
										picker
											? "Pick the location with the system folder picker"
											: "The system folder picker is available in the desktop app — type the path here"
									}
								>
									Browse…
								</Button>
							</div>
						</Field>
						<label htmlFor={gitId} className="flex cursor-pointer items-start gap-2 rounded-control border border-line bg-surface-1/60 px-2.5 py-2">
							<input
								id={gitId}
								type="checkbox"
								checked={git}
								onChange={(event) => setGit(event.target.checked)}
								disabled={busy !== undefined}
								className="mt-0.5 size-3.5 shrink-0 cursor-pointer accent-[var(--color-accent)]"
							/>
							<span className="min-w-0">
								<span className="block text-xs font-medium text-fg">Initialize a git repository</span>
								<span className="block text-[11px] leading-snug text-fg-subtle">
									Recommended — worktrees, review diffs and checkpoints need git.
								</span>
							</span>
						</label>
						{preview === undefined ? null : (
							<p className="min-w-0 truncate rounded-control border border-line bg-surface-0 px-2.5 py-1.5 font-mono text-[11px] text-fg-muted" title={preview}>
								New folder: <span className="text-fg">{preview}</span>
							</p>
						)}
					</form>
				)}

				{error === undefined ? null : (
					<p role="alert" className="rounded-control border border-red-500/30 bg-red-500/8 px-2.5 py-2 text-[11px] leading-snug break-words text-red-200">
						{error}
					</p>
				)}
			</div>
		</Modal>
	);
}
