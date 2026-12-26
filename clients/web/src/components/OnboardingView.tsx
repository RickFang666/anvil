import { useEffect, useId, useState } from "react";
import { Bot, Check, FolderGit2, Hammer, KeyRound, Network, RefreshCw, ShieldCheck, Terminal } from "lucide-react";
import type { DiscoveredProviderView } from "@anvil-agent/client-api";
import { messageOf } from "../hooks.ts";
import { useStore } from "../store.ts";
import { Badge, Button, Card, Chip, ErrorNote, Field, Select, cn } from "./ui.tsx";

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

/**
 * The providers picked when the screen opens: the current one, or the first found, plus every other
 * provider that serves the same default model — those become one pooled account behind the gateway.
 */
function defaultSelection(providers: DiscoveredProviderView[]): string[] {
	const preferred = providers.find((provider) => provider.isCurrent) ?? providers[0];
	if (preferred === undefined) return [];
	const model = preferred.defaultModel ?? preferred.models[0];
	const ids = [preferred.id];
	if (model === undefined) return ids;
	for (const provider of providers) {
		if (provider.id === preferred.id) continue;
		if (provider.defaultModel === model || provider.models.includes(model)) ids.push(provider.id);
	}
	return ids;
}

function CheckMark({ checked }: { checked: boolean }) {
	return (
		<span
			aria-hidden
			className={cn(
				"flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors duration-150 ease-snappy",
				checked ? "border-accent bg-accent text-accent-ink" : "border-line-strong bg-surface-0 text-transparent",
			)}
		>
			<Check className="size-3" strokeWidth={3} />
		</span>
	);
}

const CHOICE_BASE =
	"cursor-pointer outline-none transition-colors duration-150 ease-snappy has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/60 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-surface-0";

function ProviderCard({
	provider,
	selected,
	disabled,
	onToggle,
}: {
	provider: DiscoveredProviderView;
	selected: boolean;
	disabled: boolean;
	onToggle: () => void;
}) {
	const models = modelsOf(provider);
	const shown = models.slice(0, MAX_MODELS);
	const extra = models.length - shown.length;
	return (
		<label
			className={cn(
				CHOICE_BASE,
				"flex min-w-0 flex-col gap-2.5 rounded-card border p-4 shadow-card",
				selected
					? "border-accent/55 bg-accent/[0.06] ring-1 ring-accent/25"
					: "border-line bg-surface-1/80 hover:border-line-strong hover:bg-surface-2/50",
				disabled && "pointer-events-none opacity-60",
			)}
		>
			<input
				type="checkbox"
				className="sr-only"
				checked={selected}
				onChange={onToggle}
				disabled={disabled}
				aria-label={`Use ${provider.label}`}
			/>
			<span className="flex min-w-0 items-start gap-2.5">
				<span className="mt-0.5">
					<CheckMark checked={selected} />
				</span>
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
						<Badge tone="neutral" size="xs">
							{sourceLabel(provider.source)}
						</Badge>
					</span>
					<span className="mt-1 flex min-w-0 items-center gap-1.5">
						<Chip className="shrink-0">{provider.protocol}</Chip>
						<span className="min-w-0 truncate font-mono text-[11px] text-fg-subtle" title={provider.baseUrl}>
							{provider.baseUrl}
						</span>
					</span>
				</span>
			</span>
			{shown.length === 0 ? null : (
				<span className="flex flex-wrap items-center gap-1.5 pl-[26px]">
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
		</label>
	);
}

/** The first screen of a workspace with no model connected: pick the providers Anvil found on this machine. */
export function OnboardingView() {
	const onboarding = useStore((state) => state.onboarding);
	const applyOnboarding = useStore((state) => state.applyOnboarding);
	const refreshOnboarding = useStore((state) => state.refreshOnboarding);
	const dismissOnboarding = useStore((state) => state.dismissOnboarding);

	const providers = onboarding?.providers ?? [];
	const agents = onboarding?.agents ?? [];
	const candidates = agents.filter((agent) => agent.installed && !agent.configured);
	const project = onboarding?.project;

	const [selectedIds, setSelectedIds] = useState<string[]>(() => defaultSelection(providers));
	const [agentChoice, setAgentChoice] = useState<Record<string, boolean>>({});
	const [model, setModel] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [rescanning, setRescanning] = useState(false);
	const [error, setError] = useState<string>();

	const providersHeadingId = useId();
	const agentsHeadingId = useId();
	const modelSelectId = useId();

	// A rescan can replace the provider list: drop ids that are gone, and pick a default when none are left.
	useEffect(() => {
		setSelectedIds((current) => {
			const valid = current.filter((id) => providers.some((provider) => provider.id === id));
			return valid.length > 0 ? valid : defaultSelection(providers);
		});
	}, [providers]);

	const selectedProviders = providers.filter((provider) => selectedIds.includes(provider.id));
	// The current provider leads, so the default model starts with what the machine already used.
	const orderedProviders = [
		...selectedProviders.filter((provider) => provider.isCurrent === true),
		...selectedProviders.filter((provider) => provider.isCurrent !== true),
	];
	const modelGroups = orderedProviders
		.map((provider) => ({ provider, models: modelsOf(provider) }))
		.filter((group) => group.models.length > 0);
	const modelIds = modelGroups.flatMap((group) => group.models);
	const fallbackModel = (() => {
		for (const { provider, models: options } of modelGroups) {
			if (provider.defaultModel !== undefined) return provider.defaultModel;
			const first = options[0];
			if (first !== undefined) return first;
		}
		return undefined;
	})();
	const chosenModel = model !== undefined && modelIds.includes(model) ? model : fallbackModel;
	/** How many of the picked providers serve the chosen model: two or more become one failover pool. */
	const poolCount =
		chosenModel === undefined
			? 0
			: selectedProviders.filter((provider) => modelsOf(provider).includes(chosenModel)).length;

	const agentsToAdd = candidates.filter((agent) => agentChoice[agent.name] ?? true).map((agent) => agent.name);

	const toggleProvider = (id: string) => {
		setSelectedIds((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
	};

	const toggleAgent = (name: string) => {
		setAgentChoice((current) => ({ ...current, [name]: !(current[name] ?? true) }));
	};

	const rescan = async () => {
		setRescanning(true);
		setError(undefined);
		try {
			await refreshOnboarding();
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setRescanning(false);
		}
	};

	const apply = async () => {
		if (selectedIds.length === 0) return;
		setBusy(true);
		setError(undefined);
		try {
			await applyOnboarding({
				providerIds: selectedIds,
				agents: agentsToAdd,
				...(chosenModel === undefined ? {} : { model: chosenModel }),
			});
		} catch (caught) {
			setError(messageOf(caught));
			setBusy(false);
		}
	};

	return (
		<div className="h-dvh overflow-y-auto bg-surface-0 text-fg">
			<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-4 py-8 sm:px-6 sm:py-10">
				<div className="animate-fade-in flex flex-col gap-6">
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
						<div>
							<h1 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">Connect a model</h1>
							<p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-fg-muted">
								Anvil found these providers on this machine — from cc-switch, Claude Code, Codex or your environment. Pick one
								to use; keys stay on this machine.
							</p>
						</div>
						{project === undefined ? null : (
							<p className="flex min-w-0 items-center gap-1.5 text-[11px] text-fg-subtle">
								<FolderGit2 className="size-3.5 shrink-0" aria-hidden />
								<span className="shrink-0 text-fg-muted">Project</span>
								<span className="min-w-0 truncate font-medium text-fg-muted">{project.name}</span>
								<span aria-hidden>·</span>
								<span className="min-w-0 truncate font-mono" title={project.path}>
									{project.path}
								</span>
							</p>
						)}
					</header>

					<section aria-labelledby={providersHeadingId} className="flex flex-col gap-3">
						<div className="flex items-center justify-between gap-2">
							<h2 id={providersHeadingId} className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
								Providers found on this machine
							</h2>
							{providers.length === 0 ? null : (
								<span className="text-[11px] text-fg-subtle">Select one or more</span>
							)}
						</div>

						{providers.length === 0 ? (
							<Card className="p-4 sm:p-5">
								<div className="flex flex-col items-start gap-3.5 sm:flex-row">
									<div className="flex size-10 shrink-0 items-center justify-center rounded-card border border-line bg-surface-2 text-fg-subtle shadow-card">
										<KeyRound className="size-5" aria-hidden />
									</div>
									<div className="min-w-0 flex-1">
										<p className="text-sm font-medium text-fg">No providers found on this machine</p>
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
													Or configure a provider in <span className="text-fg-muted">cc-switch</span>, or sign in with Claude Code or
													Codex CLI. Anvil reads their config and points at the key without copying it.
												</span>
											</li>
											<li className="flex items-start gap-2">
												<KeyRound className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
												<span>
													Or skip for now and add an account by hand in the Gateway console.
												</span>
											</li>
										</ul>
										<div className="mt-4">
											<Button variant="secondary" size="md" icon={RefreshCw} loading={rescanning} onClick={() => void rescan()}>
												{rescanning ? "Rescanning…" : "Rescan"}
											</Button>
										</div>
									</div>
								</div>
							</Card>
						) : (
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
								{providers.map((provider) => (
									<ProviderCard
										key={provider.id}
										provider={provider}
										selected={selectedIds.includes(provider.id)}
										disabled={busy}
										onToggle={() => toggleProvider(provider.id)}
									/>
								))}
							</div>
						)}

						{poolCount > 1 && chosenModel !== undefined ? (
							<p className="flex items-start gap-2 rounded-control border border-accent/25 bg-accent/[0.06] px-3 py-2 text-xs leading-relaxed text-fg-muted">
								<Network className="mt-0.5 size-3.5 shrink-0 text-accent-fg" aria-hidden />
								<span className="min-w-0">
									<span className="font-medium text-fg">{poolCount} accounts</span> → pooled behind one gateway (automatic 429
									failover). They all serve <Chip>{chosenModel}</Chip>; uncheck any account you do not want in the pool.
								</span>
							</p>
						) : null}

						{modelGroups.length === 0 ? null : (
							<Field
								label="Default model"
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
									{modelGroups.map(({ provider, models: options }) =>
										modelGroups.length > 1 ? (
											<optgroup key={provider.id} label={provider.label}>
												{options.map((id) => (
													<option key={id} value={id}>
														{id}
													</option>
												))}
											</optgroup>
										) : (
											options.map((id) => (
												<option key={id} value={id}>
													{id}
												</option>
											))
										),
									)}
								</Select>
							</Field>
						)}
					</section>

					{candidates.length === 0 ? null : (
						<section aria-labelledby={agentsHeadingId} className="flex flex-col gap-2.5">
							<div>
								<h2 id={agentsHeadingId} className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
									Also add as agents
								</h2>
								<p className="mt-1 text-xs leading-relaxed text-fg-muted">
									Also add Claude Code / Codex CLI as agents you can run from the composer. They run through their own CLI on
									this machine.
								</p>
							</div>
							<div className="flex flex-col gap-2">
								{candidates.map((agent) => {
									const checked = agentChoice[agent.name] ?? true;
									return (
										<label
											key={agent.name}
											className={cn(
												CHOICE_BASE,
												"flex min-w-0 items-center gap-2.5 rounded-control border px-3 py-2.5",
												checked
													? "border-accent/40 bg-accent/[0.05]"
													: "border-line bg-surface-1/70 hover:border-line-strong hover:bg-surface-2/50",
												busy && "pointer-events-none opacity-60",
											)}
										>
											<input
												type="checkbox"
												className="sr-only"
												checked={checked}
												onChange={() => toggleAgent(agent.name)}
												disabled={busy}
												aria-label={`Also add ${agent.title} as an agent`}
											/>
											<CheckMark checked={checked} />
											<span className="min-w-0 flex-1">
												<span className="block truncate text-[13px] leading-5 font-medium text-fg">{agent.title}</span>
												<span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-fg-subtle">
													<span className="shrink-0">Run</span>
													<Chip>{agent.name}</Chip>
													<span className="min-w-0 truncate">from the composer</span>
												</span>
											</span>
											<Bot className="size-4 shrink-0 text-fg-subtle" aria-hidden />
										</label>
									);
								})}
							</div>
						</section>
					)}

					{error === undefined ? null : <ErrorNote>{error}</ErrorNote>}

					<footer className="flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:items-center sm:justify-between">
						<Button variant="ghost" size="md" onClick={dismissOnboarding} disabled={busy} className="self-start">
							Skip for now
						</Button>
						<Button
							variant="primary"
							size="lg"
							icon={Check}
							loading={busy}
							disabled={selectedIds.length === 0}
							title={selectedIds.length === 0 ? "Select at least one provider first" : undefined}
							onClick={() => void apply()}
							className="w-full sm:w-auto"
						>
							{busy ? "Connecting…" : "Use selected"}
						</Button>
					</footer>
				</div>
			</div>
		</div>
	);
}
