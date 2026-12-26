import { useEffect, useId, useRef, useState } from "react";
import {
	ArrowLeft,
	ArrowRight,
	Check,
	ChevronDown,
	FolderGit2,
	FolderOpen,
	Hammer,
	KeyRound,
	RefreshCw,
	Search,
	ShieldCheck,
	Terminal,
} from "lucide-react";
import type { DiscoveredProviderView, ProjectView } from "@anvil-agent/client-api";
import { hasFolderPicker, messageOf, pickFolder } from "../hooks.ts";
import { agentInfo, useStore, type AgentInfo, type OnboardingStep } from "../store.ts";
import { AgentChooser, agentStateOf, agentTitle } from "./AgentPicker.tsx";
import { Badge, Button, Card, Chip, ErrorNote, Field, Input, Select, Spinner, cn } from "./ui.tsx";

/** How many model ids a provider card lists before folding the rest into "+N". */
const MAX_MODELS = 4;

const SOURCE_LABELS: Record<string, string> = {
	"cc-switch": "cc-switch",
	"claude-code": "Claude Code",
	codex: "Codex",
	gemini: "Gemini",
	opencode: "OpenCode",
	env: "Environment",
};

function sourceLabel(source: DiscoveredProviderView["source"]): string {
	return SOURCE_LABELS[source] ?? source;
}

/** The models a provider offers, with its default model first when the server names one. */
function modelsOf(provider: DiscoveredProviderView): string[] {
	return [...new Set([...(provider.defaultModel === undefined ? [] : [provider.defaultModel]), ...provider.models])];
}

const STEPS: { id: OnboardingStep; label: string }[] = [
	{ id: "project", label: "Open project" },
	{ id: "executor", label: "Choose executor" },
	{ id: "model", label: "Connect model" },
];

const CHOICE_BASE =
	"flex min-w-0 w-full items-start gap-2.5 rounded-card border p-3.5 text-left shadow-card outline-none transition-colors duration-150 ease-snappy focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-60";

function choiceClass(selected: boolean): string {
	return cn(
		CHOICE_BASE,
		selected
			? "border-accent/55 bg-accent/[0.06] ring-1 ring-accent/25"
			: "border-line bg-surface-1/80 hover:border-line-strong hover:bg-surface-2/50",
	);
}

function RadioDot({ checked }: { checked: boolean }) {
	return (
		<span
			aria-hidden
			className={cn(
				"mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 ease-snappy",
				checked ? "border-accent bg-accent" : "border-line-strong bg-surface-0",
			)}
		>
			{checked ? <span className="size-1.5 rounded-full bg-accent-ink" /> : null}
		</span>
	);
}

/** One provider as a single-select card: the label and its models, with protocol and URL under Advanced. */
function ProviderCard({
	provider,
	selected,
	disabled,
	onSelect,
}: {
	provider: DiscoveredProviderView;
	selected: boolean;
	disabled: boolean;
	onSelect: () => void;
}) {
	const models = modelsOf(provider);
	const shown = models.slice(0, MAX_MODELS);
	const extra = models.length - shown.length;
	return (
		<div
			role="radio"
			aria-checked={selected}
			tabIndex={disabled ? -1 : 0}
			onClick={() => {
				if (!disabled) onSelect();
			}}
			onKeyDown={(event) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				if (!disabled) onSelect();
			}}
			className={cn(choiceClass(selected), "cursor-pointer flex-col gap-2.5")}
		>
			<span className="flex min-w-0 items-start gap-2.5">
				<RadioDot checked={selected} />
				<span className="min-w-0 flex-1">
					<span className="flex min-w-0 flex-wrap items-center gap-1.5">
						<span className="min-w-0 truncate text-[13px] leading-5 font-medium text-fg" title={provider.label}>
							{provider.label}
						</span>
						{provider.isCurrent === true ? (
							<Badge tone="accent" size="xs">
								current
							</Badge>
						) : null}
					</span>
					{shown.length === 0 ? null : (
						<span className="mt-1.5 flex flex-wrap items-center gap-1.5">
							{shown.map((model) => (
								<Chip key={model} title={model}>
									{model}
								</Chip>
							))}
							{extra > 0 ? (
								<Chip title={models.slice(MAX_MODELS).join("\n")} className="text-fg-muted">
									+{extra}
								</Chip>
							) : null}
						</span>
					)}
				</span>
			</span>
			<details
				className="pl-[26px] text-[11px] text-fg-subtle"
				onClick={(event) => event.stopPropagation()}
				onKeyDown={(event) => event.stopPropagation()}
			>
				<summary className="w-fit cursor-pointer text-[11px] font-medium text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60">
					Advanced
				</summary>
				<dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
					<dt className="text-fg-subtle">Source</dt>
					<dd className="min-w-0 truncate text-fg-muted">{sourceLabel(provider.source)}</dd>
					<dt className="text-fg-subtle">Protocol</dt>
					<dd className="min-w-0 truncate font-mono text-fg-muted">{provider.protocol}</dd>
					<dt className="text-fg-subtle">Base URL</dt>
					<dd className="min-w-0 font-mono break-all text-fg-muted">{provider.baseUrl}</dd>
				</dl>
			</details>
		</div>
	);
}

/**
 * The first-run flow, in three steps: open a project, choose an executor, and — only when Anvil's
 * own agent is chosen and no model is connected — connect a model. Skipping is remembered across
 * reloads and project switches; a failed step shows its error in place with Retry.
 */
export function OnboardingView() {
	const onboarding = useStore((state) => state.onboarding);
	const onboardingStart = useStore((state) => state.onboardingStart);
	const projects = useStore((state) => state.projects);
	const storeAgents = useStore((state) => state.agents);
	const storeAgent = useStore((state) => state.agent);
	const setAgent = useStore((state) => state.setAgent);
	const applyOnboarding = useStore((state) => state.applyOnboarding);
	const refreshOnboarding = useStore((state) => state.refreshOnboarding);
	const refreshAgents = useStore((state) => state.refreshAgents);
	const refreshProjects = useStore((state) => state.refreshProjects);
	const openProject = useStore((state) => state.openProject);
	const selectProject = useStore((state) => state.selectProject);
	const dismissOnboarding = useStore((state) => state.dismissOnboarding);

	const providers = onboarding?.providers ?? [];
	const project = onboarding?.project;
	// A project the server registered and opened before is a real workspace; a fallback home directory is not.
	const realProject = project !== undefined && project.lastOpenedAt > 0;
	const agentList: AgentInfo[] = (storeAgents.length > 0 ? storeAgents : (onboarding?.agents ?? [])).map((choice) => agentInfo(choice));
	const readyAgents = agentList.filter((info) => agentStateOf(info) === "ready");

	const [step, setStep] = useState<OnboardingStep>(() => {
		if (onboardingStart !== undefined) return onboardingStart;
		return realProject ? "executor" : "project";
	});
	const [executor, setExecutor] = useState<"anvil" | string>(() => {
		if (onboardingStart === "model") return "anvil";
		return storeAgent !== undefined && readyAgents.some((info) => info.name === storeAgent) ? storeAgent : "anvil";
	});
	const [path, setPath] = useState("");
	const [busy, setBusy] = useState<string>();
	const busyRef = useRef<string | undefined>(undefined);
	const [error, setError] = useState<{ message: string; retry?: () => void }>();
	const [showMore, setShowMore] = useState(false);
	const [selectedProviderId, setSelectedProviderId] = useState<string>();
	const [model, setModel] = useState<string>();
	const [pool, setPool] = useState(false);
	const [showPool, setShowPool] = useState(false);
	const [rescanning, setRescanning] = useState(false);

	const pathInputId = useId();
	const modelSelectId = useId();
	const picker = hasFolderPicker();

	useEffect(() => {
		void refreshProjects();
		void refreshAgents();
		void refreshOnboarding().catch(() => undefined);
	}, [refreshProjects, refreshAgents, refreshOnboarding]);

	const begin = (key: string): boolean => {
		if (busyRef.current !== undefined) return false;
		busyRef.current = key;
		setBusy(key);
		setError(undefined);
		return true;
	};
	const end = (): void => {
		busyRef.current = undefined;
		setBusy(undefined);
	};

	const openPath = async (): Promise<void> => {
		const target = path.trim();
		if (target === "" || !begin("open")) return;
		try {
			await openProject(target);
			setPath("");
			setStep("executor");
		} catch (caught) {
			setError({ message: messageOf(caught), retry: () => void openPath() });
		} finally {
			end();
		}
	};

	// The desktop shell's native folder picker opens the chosen folder and moves straight on.
	const browse = async (): Promise<void> => {
		if (!picker || !begin("browse")) return;
		try {
			const picked = await pickFolder();
			if (picked === undefined) return;
			setPath(picked);
			await openProject(picked);
			setPath("");
			setStep("executor");
		} catch (caught) {
			setError({ message: messageOf(caught), retry: () => void browse() });
		} finally {
			end();
		}
	};

	const chooseProject = async (target: ProjectView): Promise<void> => {
		if (target.id === project?.id) {
			setError(undefined);
			setStep("executor");
			return;
		}
		if (!begin(`select:${target.id}`)) return;
		try {
			await selectProject(target.id);
			setStep("executor");
		} catch (caught) {
			setError({ message: messageOf(caught), retry: () => void chooseProject(target) });
		} finally {
			end();
		}
	};

	const chooseExecutor = (name: "anvil" | string): void => {
		setError(undefined);
		setExecutor(name);
		setAgent(name === "anvil" ? undefined : name);
	};

	const nextFromExecutor = async (): Promise<void> => {
		setError(undefined);
		if (executor === "anvil") {
			setStep("model");
			return;
		}
		if (!begin("apply")) return;
		try {
			await applyOnboarding({ providerIds: [], agents: [executor] });
			setAgent(executor);
		} catch (caught) {
			setError({ message: messageOf(caught), retry: () => void nextFromExecutor() });
		} finally {
			end();
		}
	};

	// The provider the model step starts on: the current one, or the first found.
	const selectedProvider =
		providers.find((provider) => provider.id === selectedProviderId) ??
		providers.find((provider) => provider.isCurrent) ??
		providers[0];
	const providerModels = selectedProvider === undefined ? [] : modelsOf(selectedProvider);
	const chosenModel =
		model !== undefined && providerModels.includes(model)
			? model
			: (selectedProvider?.defaultModel ?? providerModels[0]);
	/** Other providers on this machine that serve the chosen model: pooling them needs a second account. */
	const otherProviders =
		selectedProvider === undefined || chosenModel === undefined
			? []
			: providers.filter((provider) => provider.id !== selectedProvider.id && modelsOf(provider).includes(chosenModel));
	const poolActive = pool && otherProviders.length > 0;

	const connectModel = async (): Promise<void> => {
		if (selectedProvider === undefined || !begin("apply")) return;
		const providerIds = poolActive ? [selectedProvider.id, ...otherProviders.map((provider) => provider.id)] : [selectedProvider.id];
		try {
			await applyOnboarding({
				providerIds,
				agents: [],
				...(chosenModel === undefined ? {} : { model: chosenModel }),
				pool: poolActive,
			});
			setAgent(undefined);
		} catch (caught) {
			setError({ message: messageOf(caught), retry: () => void connectModel() });
		} finally {
			end();
		}
	};

	const rescan = async (): Promise<void> => {
		if (rescanning) return;
		setRescanning(true);
		setError(undefined);
		try {
			await refreshOnboarding();
		} catch (caught) {
			setError({ message: messageOf(caught), retry: () => void rescan() });
		} finally {
			setRescanning(false);
		}
	};

	const steps = STEPS.map((entry) => ({ ...entry, enabled: entry.id !== "model" || executor === "anvil" }));
	const goStep = (id: OnboardingStep): void => {
		if (id === "model" && executor !== "anvil") return;
		setError(undefined);
		setStep(id);
	};
	const executorTitle = executor === "anvil" ? undefined : (agentList.find((info) => info.name === executor)?.title ?? executor);

	return (
		<div className="h-dvh overflow-y-auto bg-surface-0 text-fg">
			<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-4 py-8 sm:px-6 sm:py-10">
				<div className="animate-fade-in flex flex-col gap-5">
					<header className="flex flex-col gap-3.5">
						<div className="flex items-center gap-2.5">
							<span className="flex size-10 items-center justify-center rounded-dialog border border-accent/30 bg-accent/10 text-accent-fg shadow-card">
								<Hammer className="size-5" aria-hidden />
							</span>
							<div>
								<p className="text-sm font-semibold tracking-tight text-fg">Anvil</p>
								<p className="text-[11px] text-fg-subtle">Workspace setup</p>
							</div>
						</div>
						<nav aria-label="Setup steps">
							<ol className="flex flex-wrap items-center gap-1.5">
								{steps.map((entry, index) => (
									<li key={entry.id} className="flex items-center gap-1.5">
										<button
											type="button"
											onClick={() => goStep(entry.id)}
											disabled={!entry.enabled || busy !== undefined}
											aria-current={step === entry.id ? "step" : undefined}
											title={entry.enabled ? `Go to ${entry.label}` : "Only needed for Anvil's own agent"}
											className={cn(
												"flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-45",
												step === entry.id
													? "border-accent/50 bg-accent/10 text-accent-fg"
													: "border-line bg-surface-1 text-fg-muted hover:text-fg",
											)}
										>
											<span
												className={cn(
													"flex size-4 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums",
													step === entry.id ? "bg-accent text-accent-ink" : "bg-surface-3 text-fg-subtle",
												)}
											>
												{index + 1}
											</span>
											{entry.label}
										</button>
										{index < steps.length - 1 ? <span aria-hidden className="h-px w-3 bg-line-strong sm:w-5" /> : null}
									</li>
								))}
							</ol>
						</nav>
					</header>

					{step === "project" ? (
						<section className="flex flex-col gap-4">
							<div>
								<h1 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">Open a project</h1>
								<p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-fg-muted">
									Anvil reads and writes files and runs commands in this folder. Pick a recent project or open a folder by
									path.
								</p>
							</div>

							{realProject && project !== undefined ? (
								<Card className="flex flex-wrap items-center gap-3 p-3.5 sm:p-4">
									<FolderGit2 className="size-4 shrink-0 text-accent-fg" aria-hidden />
									<div className="min-w-0 flex-1">
										<p className="truncate text-sm font-medium text-fg" title={project.path}>
											{project.name}
										</p>
										<p className="truncate font-mono text-[11px] text-fg-subtle" title={project.path}>
											{project.path}
										</p>
									</div>
									<Button
										variant="primary"
										size="md"
										icon={ArrowRight}
										disabled={busy !== undefined}
										onClick={() => {
											setError(undefined);
											setStep("executor");
										}}
									>
										Continue with {project.name}
									</Button>
								</Card>
							) : null}

							<div className="flex flex-col gap-2">
								<h2 className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">Recent projects</h2>
								{projects.length === 0 ? (
									<p className="text-xs leading-relaxed text-fg-subtle">
										No recent projects yet. Open a folder below to start one.
									</p>
								) : (
									<ul className="flex flex-col gap-1.5">
										{projects.map((entry) => {
											const active = entry.id === project?.id;
											const selecting = busy === `select:${entry.id}`;
											return (
												<li key={entry.id}>
													<button
														type="button"
														onClick={() => void chooseProject(entry)}
														disabled={busy !== undefined}
														title={entry.path}
														className={cn(
															"flex w-full min-w-0 items-start gap-2.5 rounded-card border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-60",
															active
																? "border-accent/45 bg-accent/[0.06]"
																: "border-line bg-surface-1/70 hover:border-line-strong hover:bg-surface-2/50",
														)}
													>
														{selecting ? (
															<Spinner className="mt-0.5 size-3.5" />
														) : active ? (
															<Check className="mt-0.5 size-3.5 shrink-0 text-accent-fg" aria-hidden />
														) : (
															<FolderGit2 className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
														)}
														<span className="min-w-0 flex-1">
															<span className="flex min-w-0 items-center gap-1.5">
																<span className="min-w-0 truncate text-[13px] leading-5 font-medium text-fg">{entry.name}</span>
																{active ? (
																	<Badge tone="accent" size="xs">
																		current
																	</Badge>
																) : null}
															</span>
															<span className="block truncate font-mono text-[11px] leading-4 text-fg-subtle">{entry.path}</span>
														</span>
													</button>
												</li>
											);
										})}
									</ul>
								)}
							</div>

							<form
								onSubmit={(event) => {
									event.preventDefault();
									void openPath();
								}}
								className="flex flex-col gap-2"
							>
								<label htmlFor={pathInputId} className="text-[11px] font-medium text-fg-muted">
									Open a folder by path
								</label>
								<div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
									<Input
										id={pathInputId}
										value={path}
										onChange={(event) => setPath(event.target.value)}
										placeholder={"D:\\work\\my-app"}
										aria-label="Folder path"
										autoComplete="off"
										spellCheck={false}
										disabled={busy !== undefined}
										size="md"
										className="min-w-0 flex-1 font-mono"
									/>
									{picker ? (
										<Button
											variant="secondary"
											size="md"
											icon={FolderOpen}
											loading={busy === "browse"}
											disabled={busy !== undefined}
											onClick={() => void browse()}
											title="Pick a folder with the system folder picker"
										>
											Browse…
										</Button>
									) : null}
									<Button
										type="submit"
										variant="primary"
										size="md"
										loading={busy === "open"}
										disabled={path.trim() === "" || busy !== undefined}
									>
										{busy === "open" ? "Opening…" : "Open"}
									</Button>
								</div>
							</form>
						</section>
					) : null}

					{step === "executor" ? (
						<section className="flex flex-col gap-4">
							<div>
								<h1 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">Choose your executor</h1>
								<p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-fg-muted">
									Who works on your tasks. Outside agents run through their own CLI on this machine and sign in on their
									own; Anvil's own agent uses a model you connect.
								</p>
							</div>

							<div role="radiogroup" aria-label="Executor" className="flex flex-col gap-2">
								<button
									type="button"
									role="radio"
									aria-checked={executor === "anvil"}
									onClick={() => chooseExecutor("anvil")}
									disabled={busy !== undefined}
									className={choiceClass(executor === "anvil")}
								>
									<RadioDot checked={executor === "anvil"} />
									<span className="min-w-0 flex-1">
										<span className="flex flex-wrap items-center gap-1.5">
											<span className="text-[13px] leading-5 font-medium text-fg">Anvil's own agent</span>
											{executor === "anvil" ? (
												<Badge tone="accent" size="xs">
													selected
												</Badge>
											) : null}
										</span>
										<span className="mt-0.5 block text-[11px] leading-4 text-fg-subtle">
											Works with any model provider — connect a model next
										</span>
									</span>
								</button>
								{readyAgents.map((info) => (
									<button
										key={info.name}
										type="button"
										role="radio"
										aria-checked={executor === info.name}
										onClick={() => chooseExecutor(info.name)}
										disabled={busy !== undefined}
										className={choiceClass(executor === info.name)}
									>
										<RadioDot checked={executor === info.name} />
										<span className="min-w-0 flex-1">
											<span className="flex flex-wrap items-center gap-1.5">
												<span className="text-[13px] leading-5 font-medium text-fg">{agentTitle(info)}</span>
												{executor === info.name ? (
													<Badge tone="accent" size="xs">
														selected
													</Badge>
												) : null}
											</span>
											<span className="mt-0.5 block text-[11px] leading-4 text-fg-subtle">
												{info.description ?? "Runs through its own CLI — no model setup needed"}
											</span>
										</span>
									</button>
								))}
							</div>

							{readyAgents.length === 0 ? (
								<p className="text-xs leading-relaxed text-fg-subtle">
									No outside agents are ready in this project yet. Install one below, or continue with Anvil's own agent.
								</p>
							) : null}

							<div className="flex flex-col gap-2">
								<div>
									<Button
										variant="secondary"
										size="sm"
										icon={Search}
										aria-expanded={showMore}
										onClick={() => setShowMore((value) => !value)}
									>
										{showMore ? "Hide agent search" : "Install more agents…"}
									</Button>
								</div>
								{showMore ? (
									<Card className="p-3">
										<AgentChooser
											showAll
											allowAnvil={false}
											autoFocus
											selected={executor === "anvil" ? undefined : executor}
											onSelect={(name) => {
												if (name === undefined) return;
												chooseExecutor(name);
												setShowMore(false);
											}}
										/>
									</Card>
								) : null}
							</div>
						</section>
					) : null}

					{step === "model" ? (
						<section className="flex flex-col gap-4">
							<div>
								<h1 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">Connect a model</h1>
								<p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-fg-muted">
									Anvil found these providers on this machine. Pick the one Anvil's own agent should use; keys stay on this
									machine.
								</p>
							</div>

							{providers.length === 0 ? (
								<Card className="p-4 sm:p-5">
									<div className="flex flex-col items-start gap-3.5 sm:flex-row">
										<div className="flex size-10 shrink-0 items-center justify-center rounded-card border border-line bg-surface-2 text-fg-subtle shadow-card">
											<KeyRound className="size-5" aria-hidden />
										</div>
										<div className="min-w-0 flex-1">
											<p className="text-sm font-medium text-fg">No model providers found on this machine</p>
											<p className="mt-1 text-xs leading-relaxed text-fg-muted">
												Anvil reuses keys and logins that are already here. Add one of these, then rescan:
											</p>
											<ul className="mt-3 flex flex-col gap-2 text-xs leading-relaxed text-fg-muted">
												<li className="flex items-start gap-2">
													<Terminal className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
													<span>
														Set an environment variable such as <Chip>ANTHROPIC_API_KEY</Chip>,{" "}
														<Chip>OPENAI_API_KEY</Chip> or <Chip>GEMINI_API_KEY</Chip> where the server runs, then restart{" "}
														<code className="font-mono text-[11px] text-fg">anvil ui</code>.
													</span>
												</li>
												<li className="flex items-start gap-2">
													<ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
													<span>
														Or configure a provider in <span className="text-fg-muted">cc-switch</span>, or sign in with Claude
														Code or Codex CLI. Anvil reads their config and points at the key without copying it.
													</span>
												</li>
												<li className="flex items-start gap-2">
													<KeyRound className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
													<span>
														Or go back and pick an outside agent that signs in on its own — no model setup needed.
													</span>
												</li>
											</ul>
											<div className="mt-4">
												<Button
													variant="secondary"
													size="md"
													icon={RefreshCw}
													loading={rescanning}
													onClick={() => void rescan()}
												>
													{rescanning ? "Rescanning…" : "Rescan"}
												</Button>
											</div>
										</div>
									</div>
								</Card>
							) : (
								<>
									<div role="radiogroup" aria-label="Model provider" className="grid grid-cols-1 gap-3 md:grid-cols-2">
										{providers.map((provider) => (
											<ProviderCard
												key={provider.id}
												provider={provider}
												selected={selectedProvider?.id === provider.id}
												disabled={busy !== undefined}
												onSelect={() => {
													setSelectedProviderId(provider.id);
													setModel(undefined);
												}}
											/>
										))}
									</div>

									{providerModels.length === 0 ? null : (
										<Field
											label="Model"
											hint="New sessions start with this model; you can switch it from the composer."
											htmlFor={modelSelectId}
											className="max-w-md"
										>
											<Select
												id={modelSelectId}
												size="md"
												value={chosenModel ?? ""}
												onChange={(event) => setModel(event.target.value === "" ? undefined : event.target.value)}
												wrapperClassName="w-full"
											>
												{providerModels.map((id) => (
													<option key={id} value={id}>
														{id}
													</option>
												))}
											</Select>
										</Field>
									)}

									<div className="flex flex-col gap-2">
										<button
											type="button"
											onClick={() => setShowPool((value) => !value)}
											aria-expanded={showPool}
											className="flex w-fit items-center gap-1.5 rounded-md text-[11px] font-medium text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
										>
											<ChevronDown
												className={cn("size-3.5 transition-transform duration-150", showPool && "rotate-180")}
												aria-hidden
											/>
											Advanced options
										</button>
										{showPool ? (
											<label className="flex max-w-xl items-start gap-2 rounded-control border border-line bg-surface-1/70 px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
												<input
													type="checkbox"
													checked={poolActive}
													disabled={otherProviders.length === 0 || busy !== undefined}
													onChange={(event) => setPool(event.target.checked)}
													className="mt-0.5 size-3.5 shrink-0 accent-amber-400"
												/>
												<span className="min-w-0">
													<span className="font-medium text-fg">Pool other accounts with the same model</span>
													<span className="mt-0.5 block text-[11px] text-fg-subtle">
														{otherProviders.length === 0
															? "No other account on this machine serves this model."
															: `${otherProviders.length} other account${otherProviders.length === 1 ? "" : "s"} serve ${chosenModel ?? "this model"}; pooled, they fail over automatically when one is rate limited.`}
													</span>
												</span>
											</label>
										) : null}
									</div>
								</>
							)}
						</section>
					) : null}

					{error === undefined ? null : <ErrorNote onRetry={error.retry}>{error.message}</ErrorNote>}

					<footer className="flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:items-center sm:justify-between">
						<Button variant="ghost" size="md" onClick={dismissOnboarding} disabled={busy !== undefined} className="self-start">
							Skip setup
						</Button>
						<div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
							{step === "project" ? null : (
								<Button
									variant="secondary"
									size="lg"
									icon={ArrowLeft}
									disabled={busy !== undefined}
									onClick={() => {
										setError(undefined);
										setStep(step === "model" ? "executor" : "project");
									}}
								>
									Back
								</Button>
							)}
							{step === "project" ? null : step === "executor" ? (
								<Button
									variant="primary"
									size="lg"
									icon={executor === "anvil" ? ArrowRight : Check}
									loading={busy === "apply"}
									disabled={busy !== undefined}
									onClick={() => void nextFromExecutor()}
									className="w-full sm:w-auto"
								>
									{executor === "anvil" ? "Next: connect a model" : `Start with ${executorTitle ?? executor}`}
								</Button>
							) : (
								<Button
									variant="primary"
									size="lg"
									icon={Check}
									loading={busy === "apply"}
									disabled={busy !== undefined || selectedProvider === undefined}
									title={
										selectedProvider === undefined
											? "Pick a provider first, or skip setup and connect a model later"
											: undefined
									}
									onClick={() => void connectModel()}
									className="w-full sm:w-auto"
								>
									{busy === "apply" ? "Connecting…" : "Connect model"}
								</Button>
							)}
						</div>
					</footer>
					{step === "model" && selectedProvider === undefined ? (
						<p className="-mt-2 text-[11px] leading-4 text-fg-subtle sm:text-right">
							Pick a provider to continue, or skip setup and connect a model from the composer later.
						</p>
					) : null}
				</div>
			</div>
		</div>
	);
}
