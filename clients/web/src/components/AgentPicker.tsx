import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Bot, Check, ChevronDown, Copy, Search, X } from "lucide-react";
import { ApiError } from "@anvil-agent/client-api";
import { messageOf } from "../hooks.ts";
import { agentInfo, useStore, type AgentInfo } from "../store.ts";
import { Badge, Button, Chip, ErrorNote, IconButton, Input, Modal, Spinner, cn } from "./ui.tsx";

/** How an outside agent stands on this machine and in this project. */
export type AgentState = "ready" | "add" | "adapter-missing" | "cli-missing" | "missing";

/**
 * The four states the picker acts on:
 * - `ready`: configured and its ACP command is on PATH — click to select;
 * - `add`: the ACP command is on PATH but the project does not configure it — click to add;
 * - `adapter-missing`: the CLI is installed, the ACP adapter is not — install the adapter, not add;
 * - `cli-missing`: the ACP adapter is on PATH, the CLI it needs is not — show the CLI hint;
 * - `missing`: neither is installed — show the install hint and an Install button when one exists.
 * Older servers list only configured agents with no status fields; those read as ready.
 */
export function agentStateOf(agent: AgentInfo): AgentState {
	const configured = agent.configured !== false;
	const installed = agent.installed !== false;
	if (agent.installed === true && agent.cliInstalled === false) return "cli-missing";
	if (configured && installed) return "ready";
	if (installed) return "add";
	if (agent.cliInstalled === true) return "adapter-missing";
	return "missing";
}

export function agentTitle(agent: AgentInfo): string {
	return agent.title ?? agent.name;
}

/** A command the server sent, whether as a plain string or as `{ command, args }`. */
export function commandOf(value: unknown): string | undefined {
	if (typeof value === "string") return value.trim() === "" ? undefined : value.trim();
	if (typeof value === "object" && value !== null) {
		const record = value as { command?: unknown; args?: unknown };
		if (typeof record.command === "string" && record.command.trim() !== "") {
			const args = Array.isArray(record.args) ? record.args.filter((arg): arg is string => typeof arg === "string") : [];
			return [record.command, ...args].join(" ");
		}
	}
	return undefined;
}

/** What went wrong adding or installing an agent, with the installer's output when the server sent it. */
export function agentErrorText(error: unknown): string {
	if (error instanceof ApiError) {
		const body = error.body as { error?: unknown; output?: unknown } | undefined;
		const text = typeof body?.error === "string" && body.error.trim() !== "" ? body.error : error.message;
		const output = typeof body?.output === "string" ? body.output.trim() : "";
		return output === "" ? text : `${text}\n${output}`;
	}
	return messageOf(error);
}

/** The tail of an installer's output, where the reason for a failure usually is. */
function tail(text: string, max = 1600): string {
	return text.length > max ? `…${text.slice(-max)}` : text;
}

/** Copies text, falling back to a hidden selection where the async clipboard is not available. */
async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText !== undefined) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// An insecure origin or a denied permission falls through to the selection-based copy.
	}
	try {
		const area = document.createElement("textarea");
		area.value = text;
		area.setAttribute("readonly", "");
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		const ok = document.execCommand("copy");
		area.remove();
		return ok;
	} catch {
		return false;
	}
}

const ROW_BASE =
	"flex min-w-0 flex-1 items-start gap-2.5 rounded-control px-2 py-2 text-left outline-none transition-colors duration-150 ease-snappy hover:bg-surface-2/70 focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-60";

const STATE_DOT: Record<AgentState, string> = {
	ready: "bg-emerald-400",
	add: "bg-sky-400",
	"adapter-missing": "bg-amber-400",
	"cli-missing": "bg-amber-400",
	missing: "bg-zinc-500",
};

function stateLabel(state: AgentState): string {
	switch (state) {
		case "ready":
			return "Ready";
		case "add":
			return "Installed — add it to this project";
		case "adapter-missing":
			return "CLI found — ACP adapter missing";
		case "cli-missing":
			return "ACP adapter found — CLI missing";
		case "missing":
			return "Not installed";
	}
}

interface AgentOptionProps {
	info: AgentInfo;
	optionId?: string;
	selected?: boolean;
	active?: boolean;
	busy?: "add" | "install";
	error?: string;
	copied?: boolean;
	disabled?: boolean;
	onActivate: () => void;
	onRetry: () => void;
	onCopy: (command: string) => void;
}

/** One agent row: what it is, how it stands, its command, and the one action that fits its state. */
function AgentOption({
	info,
	optionId,
	selected = false,
	active = false,
	busy,
	error,
	copied = false,
	disabled = false,
	onActivate,
	onRetry,
	onCopy,
}: AgentOptionProps) {
	const state = agentStateOf(info);
	const title = agentTitle(info);
	const installCommand = state === "adapter-missing" || state === "missing" ? commandOf(info.installCommand) : undefined;
	const cliCommand = state === "cli-missing" ? commandOf(info.signInCommand) : undefined;
	const command = installCommand ?? cliCommand;
	const hint =
		state === "adapter-missing"
			? info.signIn?.trim()
			: state === "cli-missing"
				? (info.signIn?.trim() ?? info.install?.trim())
				: state === "missing"
					? info.install?.trim()
					: undefined;
	const actionable =
		state === "ready" || state === "add" || ((state === "adapter-missing" || state === "missing") && installCommand !== undefined);
	const action =
		busy === "install"
			? "Installing…"
			: busy === "add"
				? "Adding…"
				: state === "ready"
					? selected
						? undefined
						: "Use"
					: state === "add"
						? "Add"
						: state === "adapter-missing"
							? installCommand === undefined
								? undefined
								: "Install adapter"
							: state === "missing" && installCommand !== undefined
								? "Install"
								: undefined;
	return (
		<div
			id={optionId}
			className={cn(
				"flex min-w-0 flex-col rounded-control border transition-colors duration-150",
				selected ? "border-accent/45 bg-accent/[0.07]" : active ? "border-accent/40 bg-surface-2/60" : "border-transparent",
			)}
		>
			<button
				type="button"
				onClick={actionable ? onActivate : undefined}
				aria-current={selected ? "true" : undefined}
				aria-disabled={!actionable || disabled}
				className={cn(ROW_BASE, !actionable && "cursor-default hover:bg-transparent", !selected && "text-fg-muted hover:text-fg")}
			>
				<span className="mt-1 flex size-3.5 shrink-0 items-center justify-center">
					{busy !== undefined ? (
						<Spinner className="size-3.5" />
					) : selected ? (
						<Check className="size-3.5 text-accent-fg" aria-hidden />
					) : (
						<span aria-hidden className={cn("size-2 rounded-full", STATE_DOT[state])} />
					)}
				</span>
				<span className="min-w-0 flex-1">
					<span className="flex min-w-0 flex-wrap items-center gap-1.5">
						<span className="min-w-0 truncate text-[13px] leading-5 font-medium text-fg">{title}</span>
						{title !== info.name ? <Chip className="shrink-0">{info.name}</Chip> : null}
						{selected ? (
							<Badge tone="accent" size="xs">
								current
							</Badge>
						) : null}
					</span>
					<span
						className={cn(
							"mt-0.5 block text-[11px] leading-4",
							state === "adapter-missing" || state === "cli-missing" ? "text-amber-200/90" : "text-fg-subtle",
						)}
					>
						{stateLabel(state)}
					</span>
					{info.description === undefined || info.description === "" ? null : (
						<span className="mt-0.5 block text-[11px] leading-4 text-fg-muted">{info.description}</span>
					)}
					{busy === "install" ? (
						<span className="mt-0.5 block text-[11px] leading-4 text-fg-muted">
							Running the install command — this can take a minute…
						</span>
					) : null}
					{hint === undefined || hint === "" ? null : (
						<span className="mt-0.5 block text-[11px] leading-4 text-fg-muted">{hint}</span>
					)}
				</span>
				{action === undefined ? null : (
					<span
						className={cn(
							"mt-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium whitespace-nowrap",
							state === "ready"
								? "border-line-strong/70 bg-surface-2 text-fg-muted"
								: "border-accent/40 bg-accent/10 text-accent-fg",
						)}
					>
						{action}
					</span>
				)}
			</button>
			{command === undefined && info.docs === undefined ? null : (
				<div className="flex min-w-0 items-center gap-1 px-2 pb-2 pl-[30px]">
					{command === undefined ? null : (
						<>
							<span
								className="min-w-0 flex-1 truncate rounded-[5px] border border-line bg-surface-0/70 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-fg-subtle"
								title={command}
							>
								{command}
							</span>
							<IconButton
								label={copied ? "Copied" : `Copy command for ${title}`}
								tooltip={copied ? "Copied" : "Copy command"}
								icon={copied ? Check : Copy}
								size="sm"
								disabled={disabled || busy !== undefined}
								onClick={() => onCopy(command)}
								className="shrink-0"
							/>
						</>
					)}
					{info.docs === undefined || info.docs === "" ? null : (
						<a
							href={info.docs}
							target="_blank"
							rel="noreferrer"
							className="shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium text-fg-muted underline-offset-2 hover:text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
						>
							Docs
						</a>
					)}
				</div>
			)}
			{error === undefined ? null : (
				<div className="mx-2 mb-2 rounded-control border border-red-500/30 bg-red-500/10 px-2.5 py-2">
					<pre
						role="alert"
						className="max-h-32 overflow-auto font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-red-200"
					>
						{tail(error)}
					</pre>
					<Button size="xs" variant="secondary" className="mt-1.5" onClick={onRetry} disabled={disabled || busy !== undefined}>
						Retry
					</Button>
				</div>
			)}
		</div>
	);
}

type ChooserItem = { kind: "anvil" } | { kind: "agent"; info: AgentInfo };

export interface AgentChooserProps {
	/** The currently picked agent; undefined means Anvil's own agent. */
	selected?: string;
	onSelect: (name: string | undefined) => void;
	/** Lists Anvil's own agent as a choice. */
	allowAnvil?: boolean;
	/** Lists every preset by default instead of only the ready ones (onboarding's install list). */
	showAll?: boolean;
	/** Focuses the search box when the chooser mounts. */
	autoFocus?: boolean;
}

/**
 * The agent list shared by the composer picker and onboarding: search over every preset, only the
 * ready agents by default, an install offer when none is ready, the four-state action per row, and
 * keyboard navigation (arrows move, Enter acts, the search box keeps focus).
 */
export function AgentChooser({ selected, onSelect, allowAnvil = true, showAll = false, autoFocus = false }: AgentChooserProps) {
	const agents = useStore((state) => state.agents);
	const refreshAgents = useStore((state) => state.refreshAgents);
	const addAgent = useStore((state) => state.addAgent);
	const installAgent = useStore((state) => state.installAgent);

	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [busy, setBusy] = useState<{ name: string; action: "add" | "install" }>();
	const [errors, setErrors] = useState<Record<string, string>>({});
	const [copied, setCopied] = useState<string>();
	const [error, setError] = useState<string>();

	const rootRef = useRef<HTMLDivElement>(null);
	const baseId = useId();

	useEffect(() => {
		// New CLIs or adapters may have been installed since the page loaded.
		void refreshAgents();
	}, [refreshAgents]);

	useEffect(() => {
		if (!autoFocus) return;
		const frame = requestAnimationFrame(() => {
			rootRef.current?.querySelector<HTMLInputElement>("[data-agent-search]")?.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [autoFocus]);

	const infos = agents.map(agentInfo);
	const needle = query.trim().toLowerCase();
	const ready = infos.filter((info) => agentStateOf(info) === "ready");
	const configured = infos.filter((info) => info.configured !== false);
	const selectedInfo = selected === undefined ? undefined : infos.find((info) => info.name === selected);
	const offerMode = !showAll && needle === "" && ready.length === 0 && infos.length > 0;
	let shown: AgentInfo[];
	if (needle !== "") {
		shown = infos.filter((info) =>
			[info.name, info.title ?? "", info.description ?? ""].some((text) => text.toLowerCase().includes(needle)),
		);
	} else if (showAll) {
		shown = infos;
	} else if (offerMode) {
		// Agents whose CLI is already on the machine come first: one install step and they are ready.
		shown = [...infos].sort((left, right) => Number(right.cliInstalled === true) - Number(left.cliInstalled === true));
	} else {
		shown = [...configured, ...(selectedInfo !== undefined && !configured.includes(selectedInfo) ? [selectedInfo] : [])];
	}
	const anvilMatches = allowAnvil && (needle === "" || "anvil".includes(needle) || "own agent".includes(needle));
	const items: ChooserItem[] = [
		...(anvilMatches ? [{ kind: "anvil" as const }] : []),
		...shown.map((info) => ({ kind: "agent" as const, info })),
	];
	const active = items.length === 0 ? 0 : Math.min(activeIndex, items.length - 1);
	const optionIdOf = (item: ChooserItem): string => `${baseId}-opt-${item.kind === "anvil" ? "anvil" : item.info.name}`;

	const clearError = (name: string): void => {
		setErrors((current) => {
			if (!(name in current)) return current;
			const next = { ...current };
			delete next[name];
			return next;
		});
	};

	const add = async (info: AgentInfo): Promise<void> => {
		setBusy({ name: info.name, action: "add" });
		clearError(info.name);
		try {
			await addAgent(info.name);
			onSelect(info.name);
		} catch (caught) {
			// A 409 from the server says why the agent cannot be added; show that message as it came.
			setErrors((current) => ({ ...current, [info.name]: agentErrorText(caught) }));
		} finally {
			setBusy(undefined);
		}
	};

	const install = async (info: AgentInfo): Promise<void> => {
		setBusy({ name: info.name, action: "install" });
		clearError(info.name);
		try {
			await installAgent(info.name);
			const after = useStore.getState().agents.map(agentInfo).find((entry) => entry.name === info.name);
			const next = after === undefined ? undefined : agentStateOf(after);
			if (next === "ready") {
				onSelect(info.name);
			} else if (next === "add") {
				// Installed and not configured yet: add it to the project and pick it in one go.
				setBusy({ name: info.name, action: "add" });
				await addAgent(info.name);
				onSelect(info.name);
			}
			// Anything still missing after the install stays on screen with the refreshed state.
		} catch (caught) {
			setErrors((current) => ({ ...current, [info.name]: agentErrorText(caught) }));
		} finally {
			setBusy(undefined);
		}
	};

	const activateAgent = async (info: AgentInfo): Promise<void> => {
		if (busy !== undefined) return;
		setError(undefined);
		const state = agentStateOf(info);
		if (state === "ready") {
			onSelect(info.name);
			return;
		}
		if (state === "add") {
			await add(info);
			return;
		}
		if (state === "adapter-missing" || state === "missing") {
			if (commandOf(info.installCommand) === undefined) return;
			await install(info);
		}
	};

	const activateItem = (item: ChooserItem | undefined): void => {
		if (item === undefined) return;
		if (item.kind === "anvil") {
			if (busy === undefined) onSelect(undefined);
			return;
		}
		void activateAgent(item.info);
	};

	const move = (next: number): void => {
		setActiveIndex(next);
		requestAnimationFrame(() => {
			const item = items[next];
			if (item !== undefined) document.getElementById(optionIdOf(item))?.scrollIntoView({ block: "nearest" });
		});
	};

	const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			if (items.length === 0) return;
			event.preventDefault();
			const delta = event.key === "ArrowDown" ? 1 : -1;
			move((active + delta + items.length) % items.length);
			rootRef.current?.querySelector<HTMLInputElement>("[data-agent-search]")?.focus();
		} else if (event.key === "Home" || event.key === "End") {
			if (items.length === 0 || !(event.target instanceof HTMLInputElement)) return;
			event.preventDefault();
			move(event.key === "Home" ? 0 : items.length - 1);
		} else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
			event.preventDefault();
			activateItem(items[active]);
		}
	};

	const copy = async (name: string, command: string): Promise<void> => {
		const key = `${name}:${command}`;
		const ok = await copyText(command);
		if (!ok) {
			setError("Could not copy to the clipboard — select the command and copy it by hand.");
			return;
		}
		setCopied(key);
		window.setTimeout(() => setCopied((current) => (current === key ? undefined : current)), 1500);
	};

	const activeItem = items[active];

	return (
		<div ref={rootRef} onKeyDown={onKeyDown} className="flex min-w-0 flex-col">
			<div className="relative shrink-0 pb-2">
				<Search className="pointer-events-none absolute top-3.5 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
				<Input
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setActiveIndex(0);
					}}
					placeholder="Search agents by name or description…"
					aria-label="Search agents"
					aria-activedescendant={activeItem === undefined ? undefined : optionIdOf(activeItem)}
					data-autofocus={autoFocus ? "" : undefined}
					data-agent-search=""
					autoComplete="off"
					spellCheck={false}
					className="pr-8 pl-8"
				/>
				{query === "" ? null : (
					<button
						type="button"
						onClick={() => {
							setQuery("");
							setActiveIndex(0);
							rootRef.current?.querySelector<HTMLInputElement>("[data-agent-search]")?.focus();
						}}
						aria-label="Clear search"
						title="Clear search"
						className="absolute top-3.5 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-[5px] text-fg-subtle transition hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
					>
						<X className="size-3" aria-hidden />
					</button>
				)}
			</div>

			{error === undefined ? null : (
				<div className="shrink-0 pb-2">
					<ErrorNote>{error}</ErrorNote>
				</div>
			)}

			<div className="max-h-[min(56dvh,420px)] min-h-0 overflow-y-auto overscroll-contain">
				{offerMode ? (
					<div className="px-2 pt-1 pb-2">
						<p className="text-xs font-semibold text-fg">No outside agent is ready yet</p>
						<p className="mt-0.5 text-[11px] leading-4 text-fg-subtle">
							Install one below — agents whose CLI is already on this machine come first — or search for any agent. Anvil's own
							agent works too once a model is connected.
						</p>
					</div>
				) : null}
				{items.length === 0 ? (
					<p className="px-2 py-4 text-xs leading-relaxed text-fg-subtle">
						{needle === "" ? "No outside agents are available on this server." : `No agents match “${query.trim()}”.`}
					</p>
				) : (
					<ul className="flex flex-col gap-0.5">
						{items.map((item, index) =>
							item.kind === "anvil" ? (
								<li key="anvil">
									<button
										type="button"
										id={optionIdOf(item)}
										onClick={() => activateItem(item)}
										aria-current={selected === undefined ? "true" : undefined}
										disabled={busy !== undefined}
										className={cn(
											ROW_BASE,
											active === index && "bg-surface-2/70",
											selected === undefined
												? "bg-surface-3/80 text-fg shadow-card ring-1 ring-accent/25"
												: "text-fg-muted hover:text-fg",
										)}
									>
										<span className="mt-1 flex size-3.5 shrink-0 items-center justify-center">
											{selected === undefined ? (
												<Check className="size-3.5 text-accent-fg" aria-hidden />
											) : (
												<Bot className="size-3.5 text-fg-subtle" aria-hidden />
											)}
										</span>
										<span className="min-w-0 flex-1">
											<span className="flex min-w-0 flex-wrap items-center gap-1.5">
												<span className="min-w-0 truncate text-[13px] leading-5 font-medium text-fg">
													Anvil's own agent
												</span>
												{selected === undefined ? (
													<Badge tone="accent" size="xs">
														current
													</Badge>
												) : null}
											</span>
											<span className="mt-0.5 block text-[11px] leading-4 text-fg-subtle">
												Uses the model picked in the composer; works with any provider
											</span>
										</span>
									</button>
								</li>
							) : (
								<li key={item.info.name} className="min-w-0">
									<AgentOption
										info={item.info}
										optionId={optionIdOf(item)}
										selected={selected === item.info.name}
										active={active === index}
										busy={busy?.name === item.info.name ? busy.action : undefined}
										error={errors[item.info.name]}
										copied={copied?.startsWith(`${item.info.name}:`) === true}
										disabled={busy !== undefined}
										onActivate={() => void activateAgent(item.info)}
										onRetry={() => void activateAgent(item.info)}
										onCopy={(command) => void copy(item.info.name, command)}
									/>
								</li>
							),
						)}
					</ul>
				)}
				{needle === "" && !offerMode && !showAll && infos.length > configured.length ? (
					<p className="px-2 pt-2 text-[11px] leading-4 text-fg-subtle">
						Showing agents configured in this project. Search to see all {infos.length}.
					</p>
				) : null}
			</div>
		</div>
	);
}

/** The palette tick the picker last answered, kept across mounts so reopening the composer does not reopen the dialog. */
let handledExecutorTick = 0;

/**
 * The executor picker in the composer: the trigger names the executor and model, and the panel is
 * the shared chooser in a dialog — ready agents first, search over all presets, and one clear action
 * for each state (select, add, install adapter, install).
 */
export function AgentPicker() {
	const agents = useStore((state) => state.agents);
	const agent = useStore((state) => state.agent);
	const model = useStore((state) => state.model);
	const setAgent = useStore((state) => state.setAgent);
	const refreshAgents = useStore((state) => state.refreshAgents);
	const executorTick = useStore((state) => state.executorPickerTick);
	const [open, setOpen] = useState(false);

	// "Switch executor…" in the command palette opens this dialog, even when it lands on a fresh composer.
	useEffect(() => {
		if (executorTick === handledExecutorTick || executorTick === 0) return;
		handledExecutorTick = executorTick;
		setOpen(true);
		void refreshAgents();
	}, [executorTick, refreshAgents]);

	const selectedInfo = agent === undefined ? undefined : agents.map(agentInfo).find((info) => info.name === agent);
	const label =
		agent === undefined
			? model === undefined || model === ""
				? "Anvil agent"
				: `Anvil agent · ${model}`
			: `via ${selectedInfo?.title ?? selectedInfo?.name ?? agent}`;

	return (
		<>
			<Button
				variant="secondary"
				size="sm"
				icon={Bot}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => {
					setOpen(true);
					void refreshAgents();
				}}
				title={
					agent === undefined
						? "Pick the executor that runs your next message"
						: `${selectedInfo?.title ?? agent} runs your next message — click to switch`
				}
				className="max-w-44 justify-between bg-surface-1/70 text-fg-muted sm:max-w-60"
			>
				<span className="min-w-0 flex-1 truncate text-left">{label}</span>
				<ChevronDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
			</Button>
			<Modal
				open={open}
				onClose={() => setOpen(false)}
				title="Choose an executor"
				description="An outside agent runs through its own CLI; Anvil's own agent uses the model you connected. Switching mid-session hands the conversation over."
				size="md"
			>
				<AgentChooser
					selected={agent}
					autoFocus
					onSelect={(name) => {
						setAgent(name);
						setOpen(false);
					}}
				/>
			</Modal>
		</>
	);
}
