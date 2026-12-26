import { useEffect, useId, useState, type FormEvent } from "react";
import { FolderPlus, GitBranch } from "lucide-react";
import { ApiError } from "@anvil-agent/client-api";
import { messageOf, useGitStatus } from "../hooks.ts";
import { agentInfo, useStore } from "../store.ts";
import { agentStateOf, agentTitle } from "./AgentPicker.tsx";
import { Button, Field, Input, Modal, Select, Textarea, cn } from "./ui.tsx";

/**
 * The New thread dialog: pick the project, optionally name the thread, pick the executor and model,
 * choose whether it starts in its own git worktree, and optionally write the first message. With a
 * first message the run starts at once; without one the dialog opens a blank thread with the composer.
 */
export function NewThreadDialog() {
	const setOpen = useStore((state) => state.setNewThreadOpen);
	const setPage = useStore((state) => state.setPage);
	const projects = useStore((state) => state.projects);
	const currentProject = useStore((state) => state.currentProject);
	const serverProject = useStore((state) => state.server?.project);
	const selectProject = useStore((state) => state.selectProject);
	const agents = useStore((state) => state.agents);
	const stateAgent = useStore((state) => state.agent);
	const stateModel = useStore((state) => state.model);
	const models = useStore((state) => state.models);
	const startThread = useStore((state) => state.startThread);

	const currentId = currentProject?.id ?? serverProject?.id;
	const [projectId, setProjectId] = useState(currentId ?? "");
	const [title, setTitle] = useState("");
	const [prompt, setPrompt] = useState("");
	const [executor, setExecutor] = useState(stateAgent ?? "");
	const [model, setModel] = useState(stateModel ?? "");
	const [worktree, setWorktree] = useState(false);
	const [worktreeTouched, setWorktreeTouched] = useState(false);
	const [busy, setBusy] = useState<"project" | "create">();
	const [error, setError] = useState<string>();

	// The workspace's own git status (no session): whether the project is a repo, and its branch.
	const git = useGitStatus(undefined, projectId);
	const gitRepo = git.status?.repo === true;
	const branch = git.status?.branch ?? "";

	// A new thread starts in a worktree by default whenever the project is a git repository.
	useEffect(() => {
		if (worktreeTouched) return;
		setWorktree(gitRepo);
	}, [gitRepo, worktreeTouched]);

	const formId = useId();
	const projectFieldId = useId();
	const nameFieldId = useId();
	const promptFieldId = useId();
	const executorFieldId = useId();
	const modelFieldId = useId();
	const worktreeId = useId();

	const options = (() => {
		const list = [...projects];
		if (currentProject !== undefined && !list.some((project) => project.id === currentProject.id)) list.unshift(currentProject);
		if (currentProject === undefined && serverProject !== undefined && !list.some((project) => project.id === serverProject.id)) {
			list.unshift(serverProject);
		}
		return list;
	})();

	const choices = agents.map(agentInfo).filter((info) => agentStateOf(info) === "ready" || info.name === executor);
	const modelIds = [...new Set([...(stateModel === undefined || stateModel === "" ? [] : [stateModel]), ...(models?.models ?? []).map((choice) => choice.id), ...(model === "" ? [] : [model])])];
	const canWorktree = executor === "" && gitRepo;

	const close = () => {
		if (busy === undefined) setOpen(false);
	};

	const chooseProject = async (id: string) => {
		if (busy !== undefined) return;
		if (id === (currentProject?.id ?? serverProject?.id)) {
			setProjectId(id);
			return;
		}
		const previous = projectId;
		setProjectId(id);
		setBusy("project");
		setError(undefined);
		setWorktreeTouched(false);
		try {
			await selectProject(id);
		} catch (caught) {
			setProjectId(previous);
			// A run still working holds the workspace: the banner above the workspace says so.
			if (caught instanceof ApiError && caught.status === 409) {
				setOpen(false);
				return;
			}
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	// "Add project…" hands over to the Add project dialog, which reopens this one once a project is added.
	const addProject = () => {
		if (busy !== undefined) return;
		useStore.setState({ newThreadAfterAddProject: true, newThreadOpen: false, addProjectOpen: true });
	};

	const submit = async (event?: FormEvent<HTMLFormElement>) => {
		event?.preventDefault();
		if (busy !== undefined) return;
		setBusy("create");
		setError(undefined);
		try {
			const chosenAgent = executor === "" ? undefined : executor;
			const result = await startThread({
				title: title.trim() || undefined,
				prompt: prompt.trim() || undefined,
				agent: chosenAgent,
				model: chosenAgent === undefined && model.trim() !== "" ? model.trim() : undefined,
				worktree: chosenAgent === undefined && canWorktree && worktree,
			});
			if (!result.ok) {
				setError(result.error ?? "The thread could not start.");
				return;
			}
			setPage("chat");
			setOpen(false);
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	const startsNow = prompt.trim() !== "";

	return (
		<Modal
			open
			onClose={close}
			title="New thread"
			description="Start a task in this project. The thread shows up in the sidebar with its status."
			size="md"
			busy={busy !== undefined}
			footer={
				<>
					<Button variant="ghost" size="sm" onClick={close} disabled={busy !== undefined}>
						Cancel
					</Button>
					<Button
						type="submit"
						form={formId}
						variant="primary"
						size="sm"
						loading={busy === "create"}
						disabled={busy !== undefined}
						title={startsNow ? "Create the thread and start the run (Ctrl+Enter)" : "Create a blank thread"}
					>
						{busy === "create" ? "Starting…" : startsNow ? "Create & start" : "Create thread"}
					</Button>
				</>
			}
		>
			<form
				id={formId}
				onSubmit={(event) => void submit(event)}
				onKeyDown={(event) => {
					if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
						event.preventDefault();
						void submit();
					}
				}}
				className="flex flex-col gap-3.5"
			>
				<Field label="Project" htmlFor={projectFieldId}>
					<div className="flex items-center gap-1.5">
						<Select
							id={projectFieldId}
							value={projectId}
							onChange={(event) => void chooseProject(event.target.value)}
							disabled={busy !== undefined || options.length === 0}
							wrapperClassName="min-w-0 flex-1"
							className="w-full"
						>
							{options.length === 0 ? <option value={projectId}>Workspace</option> : null}
							{options.map((project) => (
								<option key={project.id} value={project.id}>
									{project.name} — {project.path}
								</option>
							))}
						</Select>
						<Button
							variant="secondary"
							size="sm"
							icon={FolderPlus}
							onClick={addProject}
							disabled={busy !== undefined}
							title="Open an existing folder or create a new project folder"
						>
							Add project…
						</Button>
					</div>
				</Field>

				<Field label="Name" htmlFor={nameFieldId} hint="Optional — leave empty to name the thread from your first message.">
					<Input
						id={nameFieldId}
						value={title}
						onChange={(event) => setTitle(event.target.value)}
						placeholder="e.g. Fix the failing math test"
						autoComplete="off"
						disabled={busy !== undefined}
					/>
				</Field>

				<Field
					label="First message"
					htmlFor={promptFieldId}
					hint="Optional — leave empty to open a blank thread and write from the composer. Ctrl+Enter starts it."
				>
					<Textarea
						id={promptFieldId}
						data-autofocus
						rows={3}
						value={prompt}
						onChange={(event) => setPrompt(event.target.value)}
						placeholder="What should the agent do?"
						disabled={busy !== undefined}
						className="min-h-[4.5rem]"
					/>
				</Field>

				<div className="grid gap-3 sm:grid-cols-2">
					<Field label="Executor" htmlFor={executorFieldId}>
						<Select
							id={executorFieldId}
							value={executor}
							onChange={(event) => setExecutor(event.target.value)}
							disabled={busy !== undefined}
							wrapperClassName="w-full"
							className="w-full"
						>
							<option value="">Anvil agent</option>
							{choices.map((info) => (
								<option key={info.name} value={info.name}>
									{agentTitle(info)}
								</option>
							))}
						</Select>
					</Field>
					{executor === "" ? (
						<Field label="Model" htmlFor={modelFieldId}>
							<Select
								id={modelFieldId}
								value={model}
								onChange={(event) => setModel(event.target.value)}
								disabled={busy !== undefined}
								wrapperClassName="w-full"
								className="w-full"
							>
								{modelIds.length === 0 ? <option value="">Default</option> : null}
								{modelIds.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							</Select>
						</Field>
					) : null}
				</div>

				{git.status === undefined ? null : gitRepo ? (
					<label
						htmlFor={worktreeId}
						className={cn(
							"flex items-start gap-2 rounded-control border border-line bg-surface-1/60 px-2.5 py-2",
							executor === "" ? "cursor-pointer" : "cursor-not-allowed opacity-70",
						)}
					>
						<input
							id={worktreeId}
							type="checkbox"
							checked={canWorktree && worktree}
							disabled={executor !== "" || busy !== undefined}
							onChange={(event) => {
								setWorktreeTouched(true);
								setWorktree(event.target.checked);
							}}
							className="mt-0.5 size-3.5 shrink-0 cursor-pointer accent-[var(--color-accent)] disabled:cursor-not-allowed"
						/>
						<span className="min-w-0">
							<span className="flex items-center gap-1.5 text-xs font-medium text-fg">
								<GitBranch className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
								Start in a new worktree
							</span>
							<span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">
								{executor === ""
									? `Creates a separate checkout on its own anvil/… branch from ${branch === "" ? "HEAD" : branch}, so this thread never touches your working copy.`
									: "Only Anvil's own agent can work in a worktree."}
							</span>
						</span>
					</label>
				) : (
					<p className="rounded-control border border-line bg-surface-1/60 px-2.5 py-2 text-[11px] leading-snug text-fg-subtle">
						This folder is not a git repository — the thread works directly in the project folder. Initialize git to
						get worktrees, diffs and checkpoints.
					</p>
				)}

				{error === undefined ? null : (
					<p
						role="alert"
						className="rounded-control border border-red-500/30 bg-red-500/8 px-2.5 py-2 text-[11px] leading-snug break-words text-red-200"
					>
						{error}
					</p>
				)}
			</form>
		</Modal>
	);
}
