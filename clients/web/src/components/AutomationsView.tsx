import { useEffect, useId, useState, type FormEvent } from "react";
import { Clock, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { ScheduleEntry } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { messageOf } from "../hooks.ts";
import { useStore } from "../store.ts";
import { permissionModeInfo, permissionModeText } from "./Composer.tsx";
import {
	Badge,
	Button,
	Card,
	ConfirmDialog,
	EmptyState,
	ErrorNote,
	Field,
	IconButton,
	Input,
	Loading,
	Select,
	Textarea,
	cn,
} from "./ui.tsx";

const EVERY_PRESETS = ["30s", "15m", "2h", "1d"] as const;

/** How far away a next run is, in words: `due now`, `in 45s`, `in 12m`, `in 2.5h`, `in 3d`. */
function relativeFuture(iso: string): string {
	const at = Date.parse(iso);
	if (Number.isNaN(at)) return "at an unknown time";
	const diff = at - Date.now();
	if (diff <= 1000) return "due now";
	const seconds = Math.round(diff / 1000);
	if (seconds < 60) return `in ${seconds}s`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `in ${minutes}m`;
	const hours = diff / 3_600_000;
	if (hours < 24) return `in ${hours.toFixed(1).replace(/\.0$/, "")}h`;
	return `in ${Math.round(hours / 24)}d`;
}

function Switch({
	checked,
	disabled,
	label,
	onChange,
}: {
	checked: boolean;
	disabled?: boolean;
	label: string;
	onChange: (next: boolean) => void;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={() => onChange(!checked)}
			className={cn(
				"relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-0 disabled:pointer-events-none disabled:opacity-50",
				checked ? "border-accent/60 bg-accent/70" : "border-line-strong bg-surface-3",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"inline-block size-3.5 rounded-full bg-surface-0 shadow-card transition-transform duration-150 ease-snappy",
					checked ? "translate-x-[18px]" : "translate-x-0.5",
				)}
			/>
		</button>
	);
}

/**
 * The Automations page: the scheduled runs of the project in `.anvil/schedule.json`. It lists each
 * entry with when it runs next, switches entries on or off, deletes them, and adds new ones. The CLI
 * (`anvil schedule run`) is what starts the entries that are due; this page only edits the schedule.
 */
export function AutomationsView() {
	const cwd = useStore((state) => state.server?.cwd);
	const models = useStore((state) => state.models);
	const permissionModes = useStore((state) => state.server?.permissionModes) ?? [];

	const [entries, setEntries] = useState<ScheduleEntry[]>();
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string>();
	const [tick, setTick] = useState(0);
	const [busyId, setBusyId] = useState<string>();
	const [actionError, setActionError] = useState<string>();
	const [confirming, setConfirming] = useState<ScheduleEntry>();

	const [idValue, setIdValue] = useState("");
	const [prompt, setPrompt] = useState("");
	const [preset, setPreset] = useState<string>("30s");
	const [custom, setCustom] = useState("");
	const [model, setModel] = useState("");
	const [permission, setPermission] = useState("");
	const [adding, setAdding] = useState(false);
	const [formError, setFormError] = useState<string>();

	const formId = useId();
	const modelListId = useId();
	const idField = `${formId}-id`;
	const promptField = `${formId}-prompt`;
	const everyField = `${formId}-every`;
	const customField = `${formId}-custom`;
	const modelField = `${formId}-model`;
	const permissionField = `${formId}-permission`;

	useEffect(() => {
		let cancelled = false;
		const controller = new AbortController();
		setLoading(true);
		client.schedule(controller.signal).then(
			(next) => {
				if (cancelled) return;
				setEntries(Array.isArray(next.entries) ? next.entries : []);
				setLoadError(undefined);
				setLoading(false);
			},
			(error: unknown) => {
				if (cancelled) return;
				setLoadError(messageOf(error));
				setLoading(false);
			},
		);
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [cwd, tick]);

	// Switching projects shows the new project's schedule, never the last project's.
	useEffect(() => {
		setEntries(undefined);
		setActionError(undefined);
		setConfirming(undefined);
		setFormError(undefined);
	}, [cwd]);

	const toggle = async (entry: ScheduleEntry) => {
		if (busyId !== undefined) return;
		setBusyId(entry.id);
		setActionError(undefined);
		try {
			const next = await client.scheduleSetEnabled(entry.id, !entry.enabled);
			setEntries(next.entries);
		} catch (error) {
			setActionError(messageOf(error));
		} finally {
			setBusyId(undefined);
		}
	};

	const remove = async () => {
		const target = confirming;
		if (target === undefined || busyId !== undefined) return;
		setBusyId(target.id);
		setActionError(undefined);
		try {
			const next = await client.scheduleRemove(target.id);
			setEntries(next.entries);
			setConfirming(undefined);
		} catch (error) {
			setConfirming(undefined);
			setActionError(messageOf(error));
		} finally {
			setBusyId(undefined);
		}
	};

	const add = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (adding) return;
		const id = idValue.trim();
		const text = prompt.trim();
		const every = preset === "custom" ? custom.trim() : preset;
		if (id === "" || text === "" || every === "") {
			setFormError("Give the automation an id, a prompt and how often it runs.");
			return;
		}
		setAdding(true);
		setFormError(undefined);
		try {
			const next = await client.scheduleAdd({
				id,
				prompt: text,
				every,
				...(model.trim() === "" ? {} : { model: model.trim() }),
				...(permission === "" ? {} : { permission }),
			});
			setEntries(next.entries);
			setIdValue("");
			setPrompt("");
			setModel("");
			setPermission("");
			setPreset("30s");
			setCustom("");
		} catch (error) {
			setFormError(messageOf(error));
		} finally {
			setAdding(false);
		}
	};

	const modelIds = (models?.models ?? []).map((choice) => choice.id);
	const modes = [...new Set([...permissionModes])];

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-0">
			<div className="shrink-0 border-b border-line bg-surface-1/40">
				<div className="mx-auto flex w-full max-w-4xl flex-col px-4 sm:px-6">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-4 pb-3">
						<div className="flex min-w-0 items-center gap-2.5">
							<span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/30 bg-accent/10 text-accent-fg">
								<Clock className="size-4.5" aria-hidden />
							</span>
							<div className="min-w-0">
								<h1 className="text-base leading-6 font-semibold tracking-tight text-fg">Automations</h1>
								<p className="mt-0.5 truncate text-[11px] leading-4 text-fg-subtle">Scheduled runs for this project</p>
							</div>
						</div>
						<div className="ml-auto flex shrink-0 items-center gap-1.5">
							<Button
								variant="secondary"
								size="sm"
								icon={RefreshCw}
								loading={loading && entries !== undefined}
								disabled={loading}
								onClick={() => setTick((value) => value + 1)}
								title="Reload the schedule"
							>
								Refresh
							</Button>
						</div>
					</div>
					<p className="pb-3 text-xs leading-relaxed text-fg-muted">
						Each entry is a prompt on a timer, kept in{" "}
						<code className="rounded bg-black/30 px-1 py-px font-mono text-[11px] text-fg">.anvil/schedule.json</code>. The CLI
						starts the entries that are due with{" "}
						<code className="rounded bg-black/30 px-1 py-px font-mono text-[11px] text-fg">anvil schedule run</code> — this page
						edits the schedule, it does not start runs itself.
					</p>
				</div>
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-4 sm:px-6">
					<section className="flex flex-col gap-2.5" aria-label="Scheduled entries">
						<div className="flex items-center gap-2">
							<h2 className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">Schedule</h2>
							{entries === undefined ? null : (
								<span className="rounded-full border border-line bg-surface-2 px-1.5 py-px font-mono text-[10px] leading-4 text-fg-subtle tabular-nums">
									{entries.length}
								</span>
							)}
						</div>
						{actionError === undefined ? null : (
							<ErrorNote onRetry={() => setActionError(undefined)}>{actionError}</ErrorNote>
						)}
						{entries === undefined ? (
							loadError === undefined ? (
								<Loading label="Loading the schedule…" className="py-10" />
							) : (
								<ErrorNote onRetry={() => setTick((value) => value + 1)}>{loadError}</ErrorNote>
							)
						) : entries.length === 0 ? (
							<EmptyState
								icon={Clock}
								title="No automations yet"
								description={
									<>
										Automations are scheduled runs: Anvil starts a prompt on a timer, like a nightly test check or a weekly
										dependency review. Add one below and it is saved to{" "}
										<span className="font-mono">.anvil/schedule.json</span>;{" "}
										<span className="font-mono">anvil schedule run</span> starts the entries that are due.
									</>
								}
							/>
						) : (
							<ul className="flex flex-col gap-2">
								{entries.map((entry) => {
									const enabled = entry.enabled === true;
									const busy = busyId === entry.id;
									const every = entry.every ?? "?";
									const info = entry.permission === undefined ? undefined : permissionModeInfo(entry.permission);
									return (
										<li key={entry.id}>
											<Card className={cn("flex items-start gap-2.5 p-3", !enabled && "bg-surface-1/50")}>
												<span
													className={cn(
														"mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-[7px] border",
														enabled
															? "border-accent/25 bg-accent/10 text-accent-fg"
															: "border-line bg-surface-2 text-fg-subtle",
													)}
												>
													<Clock className="size-3.5" aria-hidden />
												</span>
												<div className="min-w-0 flex-1">
													<div className="flex flex-wrap items-center gap-1.5">
														<span className="min-w-0 truncate font-mono text-xs font-medium text-fg" title={entry.id}>
															{entry.id}
														</span>
														<Badge tone="neutral" size="xs">
															every {every}
														</Badge>
														{entry.model === undefined || entry.model === "" ? null : (
															<Badge tone="outline" size="xs" className="max-w-full truncate font-mono">
																{entry.model}
															</Badge>
														)}
														{info === undefined ? null : (
															<Badge tone="outline" size="xs" title={info.description}>
																{info.label}
															</Badge>
														)}
													</div>
													<p className="mt-1 text-[13px] leading-5 break-words whitespace-pre-wrap text-fg">
														{entry.prompt ?? ""}
													</p>
													<p className="mt-1 text-[11px] leading-4 text-fg-subtle" title={entry.nextRunAt}>
														{enabled ? `Next run ${relativeFuture(entry.nextRunAt)}` : "Paused — never runs until switched on"}
													</p>
												</div>
												<div className="flex shrink-0 items-center gap-1">
													<Switch
														checked={enabled}
														disabled={busyId !== undefined}
														label={enabled ? `Pause ${entry.id}` : `Enable ${entry.id}`}
														onChange={() => void toggle(entry)}
													/>
													<IconButton
														label={`Delete ${entry.id}`}
														tooltip="Delete automation"
														icon={Trash2}
														variant="ghost"
														size="sm"
														disabled={busyId !== undefined}
														onClick={() => {
															setActionError(undefined);
															setConfirming(entry);
														}}
														className="text-fg-subtle hover:text-red-300"
													/>
												</div>
											</Card>
										</li>
									);
								})}
							</ul>
						)}
					</section>

					<section aria-label="Add an automation">
						<Card className="p-3.5">
							<form onSubmit={(event) => void add(event)} className="flex flex-col gap-3">
								<div className="flex items-center gap-2">
									<span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-accent/25 bg-accent/10 text-accent-fg">
										<Plus className="size-3.5" aria-hidden />
									</span>
									<h2 className="text-xs font-medium text-fg">Add an automation</h2>
								</div>
								<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
									<Field
										label="Id"
										htmlFor={idField}
										hint="Letters, digits, - and _. Used to list and remove the entry."
									>
										<Input
											id={idField}
											value={idValue}
											onChange={(event) => setIdValue(event.target.value)}
											placeholder="nightly-tests"
											autoComplete="off"
											spellCheck={false}
											disabled={adding}
											className="font-mono"
										/>
									</Field>
									<Field label="Every" htmlFor={everyField} hint="How often the entry runs once due.">
										<div className="flex items-center gap-1.5">
											<Select
												id={everyField}
												value={preset}
												onChange={(event) => setPreset(event.target.value)}
												disabled={adding}
												wrapperClassName="min-w-0 flex-1"
											>
												{EVERY_PRESETS.map((value) => (
													<option key={value} value={value}>
														{value}
													</option>
												))}
												<option value="custom">custom…</option>
											</Select>
											{preset === "custom" ? (
												<Input
													value={custom}
													onChange={(event) => setCustom(event.target.value)}
													placeholder="e.g. 45m"
													aria-label="Custom interval"
													id={customField}
													autoComplete="off"
													spellCheck={false}
													disabled={adding}
													className="min-w-0 flex-1 font-mono"
												/>
											) : null}
										</div>
									</Field>
									<Field label="Prompt" htmlFor={promptField} className="sm:col-span-2">
										<Textarea
											id={promptField}
											value={prompt}
											rows={2}
											onChange={(event) => setPrompt(event.target.value)}
											placeholder="Run the test suite and summarize what failed."
											disabled={adding}
										/>
									</Field>
									<Field label="Model (optional)" htmlFor={modelField} hint="Empty uses the project's model.">
										<Input
											id={modelField}
											value={model}
											onChange={(event) => setModel(event.target.value)}
											placeholder="Project default"
											list={modelListId}
											autoComplete="off"
											spellCheck={false}
											disabled={adding}
											className="font-mono"
										/>
										<datalist id={modelListId}>
											{modelIds.map((id) => (
												<option key={id} value={id} />
											))}
										</datalist>
									</Field>
									<Field label="Permission (optional)" htmlFor={permissionField} hint="Empty uses the project's permission mode.">
										<Select
											id={permissionField}
											value={permission}
											onChange={(event) => setPermission(event.target.value)}
											disabled={adding}
										>
											<option value="">Project default</option>
											{modes.map((mode) => (
												<option key={mode} value={mode} title={permissionModeInfo(mode).description}>
													{permissionModeText(mode)}
												</option>
											))}
										</Select>
									</Field>
								</div>
								{formError === undefined ? null : <ErrorNote>{formError}</ErrorNote>}
								<div className="flex flex-wrap items-center gap-2">
									<Button
										type="submit"
										variant="primary"
										size="sm"
										icon={Plus}
										loading={adding}
										disabled={adding || idValue.trim() === "" || prompt.trim() === "" || (preset === "custom" && custom.trim() === "")}
										title="Add this entry to the project's schedule"
									>
										Add automation
									</Button>
									<span className="text-[11px] text-fg-subtle">
										Saved to <span className="font-mono">.anvil/schedule.json</span>
									</span>
								</div>
							</form>
						</Card>
					</section>
				</div>
			</div>

			<ConfirmDialog
				open={confirming !== undefined}
				title="Delete automation?"
				description={
					confirming === undefined
						? undefined
						: `“${confirming.id}” will be removed from .anvil/schedule.json. Runs it already started are not touched.`
				}
				confirmLabel="Delete"
				busy={confirming !== undefined && busyId === confirming.id}
				onConfirm={() => void remove()}
				onCancel={() => {
					if (busyId === undefined) setConfirming(undefined);
				}}
			/>
		</div>
	);
}
