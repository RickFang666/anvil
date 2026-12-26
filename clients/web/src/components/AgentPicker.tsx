import { useEffect, useId, useRef, useState } from "react";
import { Bot, Check, ChevronDown, Copy, X } from "lucide-react";
import { ApiError } from "@anvil-agent/client-api";
import { messageOf } from "../hooks.ts";
import { agentInfo, useStore, type AgentInfo } from "../store.ts";
import { Badge, Button, Chip, ErrorNote, IconButton, Spinner, cn } from "./ui.tsx";

type AgentStatus = "ready" | "installed" | "missing";

/** How an outside agent stands on this machine. Older servers list only configured agents, with no status fields. */
function statusOf(agent: AgentInfo): AgentStatus {
	if (agent.configured !== false) return "ready";
	if (agent.installed === true || agent.cliInstalled === true) return "installed";
	return "missing";
}

const STATUS_DOT: Record<AgentStatus, string> = {
	ready: "bg-emerald-400",
	installed: "bg-amber-400",
	missing: "bg-zinc-500",
};

function statusLabel(agent: AgentInfo, status: AgentStatus): string {
	if (status === "ready") return "Ready";
	if (status === "installed") {
		if (agent.installed === true && agent.cliInstalled === true) return "CLI and ACP adapter found";
		if (agent.cliInstalled === true) return "CLI found, ACP adapter missing";
		return "ACP adapter installed";
	}
	return "Not installed";
}

/** A command the server sent, whether as a plain string or as `{ command, args }`. */
function commandOf(value: unknown): string | undefined {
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
function agentErrorText(error: unknown): string {
	if (error instanceof ApiError) {
		const body = error.body as { error?: unknown; output?: unknown } | undefined;
		const text = typeof body?.error === "string" && body.error.trim() !== "" ? body.error : error.message;
		const output = typeof body?.output === "string" ? body.output.trim() : "";
		return output === "" ? text : `${text}\n${output}`;
	}
	return messageOf(error);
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

/**
 * Orca-style agent launcher for the composer: the trigger shows which agent runs the next message,
 * and the panel lists every local agent — ready ones to pick, installed ones to add with one click,
 * missing ones with install hints, a copyable install command and an Install action that reports its output.
 */
export function AgentPicker() {
	const agents = useStore((state) => state.agents);
	const agent = useStore((state) => state.agent);
	const setAgent = useStore((state) => state.setAgent);
	const addAgent = useStore((state) => state.addAgent);
	const installAgent = useStore((state) => state.installAgent);
	const refreshAgents = useStore((state) => state.refreshAgents);

	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState<{ name: string; action: "add" | "install" }>();
	const [error, setError] = useState<string>();
	const [installErrors, setInstallErrors] = useState<Record<string, string>>({});
	const [copied, setCopied] = useState<string>();

	const panelRef = useRef<HTMLDivElement>(null);
	const panelId = useId();

	// Escape closes the panel and returns focus to the trigger; a press anywhere else closes it too.
	useEffect(() => {
		if (!open) return;
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const frame = requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }));
		const onPointerDown = (event: PointerEvent) => {
			if (!(event.target instanceof Node)) return;
			const panel = panelRef.current;
			if (panel !== null && panel.contains(event.target)) return;
			if (opener !== null && opener.contains(event.target)) return;
			setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
			opener?.focus?.({ preventScroll: true });
		};
	}, [open]);

	const toggle = () => {
		if (open) {
			setOpen(false);
			return;
		}
		setError(undefined);
		setOpen(true);
		// New CLIs may have been installed since the page loaded.
		void refreshAgents();
	};

	const clearInstallError = (name: string) => {
		setInstallErrors((current) => {
			if (!(name in current)) return current;
			const next = { ...current };
			delete next[name];
			return next;
		});
	};

	const pickAnvil = () => {
		if (busy !== undefined) return;
		setAgent(undefined);
		setOpen(false);
	};

	const activate = async (info: AgentInfo, status: AgentStatus) => {
		if (busy !== undefined) return;
		setError(undefined);
		if (status === "ready") {
			setAgent(info.name);
			setOpen(false);
			return;
		}
		if (status === "installed") {
			setBusy({ name: info.name, action: "add" });
			clearInstallError(info.name);
			try {
				await addAgent(info.name);
				setOpen(false);
			} catch (caught) {
				setError(agentErrorText(caught));
			} finally {
				setBusy(undefined);
			}
			return;
		}
		setBusy({ name: info.name, action: "install" });
		clearInstallError(info.name);
		try {
			await installAgent(info.name);
			// An installer that also configures the agent finishes the job; otherwise the row turns into "Add".
			const after = useStore.getState();
			const updated = after.agents.map(agentInfo).find((entry) => entry.name === info.name);
			if (updated !== undefined && statusOf(updated) === "ready") {
				setAgent(info.name);
				setOpen(false);
			}
		} catch (caught) {
			setInstallErrors((current) => ({ ...current, [info.name]: agentErrorText(caught) }));
		} finally {
			setBusy(undefined);
		}
	};

	const copy = async (key: string, text: string) => {
		const ok = await copyText(text);
		if (!ok) {
			setError("Could not copy to the clipboard — select the command and copy it by hand.");
			return;
		}
		setCopied(key);
		window.setTimeout(() => setCopied((current) => (current === key ? undefined : current)), 1500);
	};

	const selectedEntry = agent === undefined ? undefined : agents.find((choice) => choice.name === agent);
	const selectedInfo = selectedEntry === undefined ? undefined : agentInfo(selectedEntry);
	const label = agent === undefined ? "Anvil agent" : (selectedInfo?.title ?? agent);

	return (
		<>
			<Button
				variant="secondary"
				size="sm"
				icon={Bot}
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-controls={panelId}
				onClick={toggle}
				title="Pick the agent that runs your next message"
				className="max-w-36 justify-between bg-surface-1/70 text-fg-muted sm:max-w-48"
			>
				<span className="min-w-0 flex-1 truncate text-left">{label}</span>
				<ChevronDown
					className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-180")}
					aria-hidden
				/>
			</Button>

			{open ? (
				<div
					ref={panelRef}
					id={panelId}
					role="dialog"
					aria-label="Choose an agent"
					tabIndex={-1}
					className="animate-pop-in absolute inset-x-0 bottom-full z-30 mb-2 flex max-h-[min(70dvh,480px)] flex-col overflow-hidden rounded-card border border-line-strong bg-surface-1 text-left shadow-dialog outline-none"
				>
					<div className="flex shrink-0 items-start justify-between gap-2 border-b border-line px-3 py-2">
						<div className="min-w-0">
							<p className="text-xs font-semibold tracking-tight text-fg">Agent for the next message</p>
							<p className="mt-0.5 text-[11px] leading-4 text-fg-subtle">
								Switch any time — mid-session switches hand the conversation over to the new agent.
							</p>
						</div>
						<IconButton label="Close agent picker" tooltip="Close (Esc)" icon={X} onClick={() => setOpen(false)} />
					</div>

					{error === undefined ? null : (
						<div className="shrink-0 px-2.5 pt-2.5">
							<ErrorNote>{error}</ErrorNote>
						</div>
					)}

					<ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
						<li>
							<button
								type="button"
								onClick={pickAnvil}
								aria-current={agent === undefined ? "true" : undefined}
								disabled={busy !== undefined}
								className={cn(
									ROW_BASE,
									agent === undefined ? "bg-surface-3/80 shadow-card ring-1 ring-accent/25" : "text-fg-muted hover:text-fg",
								)}
							>
								<span className="mt-1 flex size-3.5 shrink-0 items-center justify-center">
									{agent === undefined ? (
										<Check className="size-3.5 text-accent-fg" aria-hidden />
									) : (
										<Bot className="size-3.5 text-fg-subtle" aria-hidden />
									)}
								</span>
								<span className="min-w-0 flex-1">
									<span className="flex min-w-0 items-center gap-1.5">
										<span className="min-w-0 truncate text-[13px] leading-5 font-medium text-fg">Anvil agent</span>
										{agent === undefined ? (
											<Badge tone="accent" size="xs">
												current
											</Badge>
										) : null}
									</span>
									<span className="mt-0.5 block text-[11px] leading-4 text-fg-subtle">
										Anvil's own agent, using the model picked in the composer
									</span>
								</span>
							</button>
						</li>

						{agents.map((choice) => {
							const info = agentInfo(choice);
							const status = statusOf(info);
							const selected = agent === info.name;
							const title = info.title ?? info.name;
							const working = busy?.name === info.name;
							const command =
								status === "missing"
									? commandOf(info.installCommand)
									: status === "installed"
										? commandOf(info.signInCommand)
										: undefined;
							const commandLabel = status === "installed" ? "sign-in command" : "install command";
							const hint =
								status === "installed"
									? info.signIn?.trim()
									: status === "missing"
										? info.install?.trim()
										: undefined;
							const installError = installErrors[info.name];
							const action =
								status === "ready"
									? selected
										? undefined
										: "Use"
									: status === "installed"
										? working
											? "Adding…"
											: "Add"
										: working
											? "Installing…"
											: "Install";
							const copyKey = `${info.name}:${command ?? ""}`;
							return (
								<li key={info.name} className="min-w-0">
									<div
										className={cn(
											"flex min-w-0 items-start gap-0.5 rounded-control border transition-colors duration-150",
											selected ? "border-accent/45 bg-accent/[0.07]" : "border-transparent",
										)}
									>
										<button
											type="button"
											onClick={() => void activate(info, status)}
											aria-current={selected ? "true" : undefined}
											disabled={busy !== undefined}
											className={ROW_BASE}
										>
											<span className="mt-1 flex size-3.5 shrink-0 items-center justify-center">
												{working ? (
													<Spinner className="size-3.5" />
												) : selected ? (
													<Check className="size-3.5 text-accent-fg" aria-hidden />
												) : (
													<span aria-hidden className={cn("size-2 rounded-full", STATUS_DOT[status])} />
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
												<span className="mt-0.5 block text-[11px] leading-4 text-fg-subtle">
													{statusLabel(info, status)}
												</span>
												{info.description === undefined || info.description === "" ? null : (
													<span className="mt-0.5 block text-[11px] leading-4 text-fg-muted">{info.description}</span>
												)}
												{hint === undefined || hint === "" ? null : (
													<span className="mt-0.5 block text-[11px] leading-4 text-fg-muted">{hint}</span>
												)}
												{command === undefined ? null : (
													<span
														className="mt-1 block truncate rounded-[5px] border border-line bg-surface-0/70 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-fg-subtle"
														title={command}
													>
														{command}
													</span>
												)}
											</span>
											{action === undefined ? null : (
												<span
													className={cn(
														"mt-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium whitespace-nowrap",
														status === "ready"
															? "border-line-strong/70 bg-surface-2 text-fg-muted"
															: "border-accent/40 bg-accent/10 text-accent-fg",
													)}
												>
													{action}
												</span>
											)}
										</button>
										{command === undefined ? null : (
											<IconButton
												label={copied === copyKey ? "Copied" : `Copy ${commandLabel} for ${title}`}
												tooltip={copied === copyKey ? "Copied" : `Copy ${commandLabel}`}
												icon={copied === copyKey ? Check : Copy}
												size="sm"
												disabled={busy !== undefined}
												onClick={() => void copy(copyKey, command)}
												className="mt-1.5 mr-1"
											/>
										)}
									</div>
									{installError === undefined ? null : (
										<pre
											role="alert"
											className="mt-1.5 max-h-40 overflow-auto rounded-control border border-red-500/30 bg-red-500/10 px-2.5 py-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-red-200"
										>
											{installError}
										</pre>
									)}
								</li>
							);
						})}
					</ul>
				</div>
			) : null}
		</>
	);
}
