import { useState } from "react";
import {
	ArrowUpRight,
	Bot,
	Cpu,
	FolderGit2,
	Info,
	Keyboard,
	Network,
	Network as NetworkIcon,
	RefreshCw,
	Sparkles,
} from "lucide-react";
import { agentInfo, useStore } from "../store.ts";
import { agentStateOf, agentTitle } from "./AgentPicker.tsx";
import { permissionModeInfo } from "./Composer.tsx";
import { Badge, Button, Card, Field, Select, cn } from "./ui.tsx";

type SectionId = "composer" | "defaults" | "workspace" | "about";

const SECTIONS: { id: SectionId; label: string; icon: typeof Keyboard }[] = [
	{ id: "composer", label: "Composer", icon: Keyboard },
	{ id: "defaults", label: "Defaults", icon: Cpu },
	{ id: "workspace", label: "Workspace", icon: FolderGit2 },
	{ id: "about", label: "About", icon: Info },
];

function SectionTitle({ title, description }: { title: string; description: string }) {
	return (
		<div>
			<h1 className="text-base font-semibold tracking-tight text-fg">{title}</h1>
			<p className="mt-1 text-xs leading-relaxed text-fg-muted">{description}</p>
		</div>
	);
}

/** A labelled switch row: the whole row is the label, the checkbox sits on the right. */
function ToggleRow({
	label,
	description,
	checked,
	onChange,
}: {
	label: string;
	description: string;
	checked: boolean;
	onChange: (value: boolean) => void;
}) {
	return (
		<label className="flex cursor-pointer items-start gap-3 rounded-card border border-line bg-surface-1/70 p-3.5 shadow-card">
			<span className="min-w-0 flex-1">
				<span className="block text-sm font-medium text-fg">{label}</span>
				<span className="mt-1 block text-xs leading-relaxed text-fg-muted">{description}</span>
			</span>
			<input
				type="checkbox"
				checked={checked}
				onChange={(event) => onChange(event.target.checked)}
				className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--color-accent)]"
			/>
		</label>
	);
}

function ComposerSettings() {
	const queueFollowUps = useStore((state) => state.queueFollowUps);
	const setQueueFollowUps = useStore((state) => state.setQueueFollowUps);
	return (
		<>
			<SectionTitle
				title="Composer"
				description="How messages behave while a run is working and how the input box sends them."
			/>
			<ToggleRow
				label="Queue follow-ups while a run works"
				description="On: Enter queues a follow-up to send when the turn ends, and Ctrl+Enter steers the run at once. Off: Enter steers and Ctrl+Enter queues. Shift+Enter always adds a new line, and Esc stops the run."
				checked={queueFollowUps}
				onChange={setQueueFollowUps}
			/>
		</>
	);
}

function DefaultsSettings() {
	const agents = useStore((state) => state.agents);
	const agent = useStore((state) => state.agent);
	const setAgent = useStore((state) => state.setAgent);
	const model = useStore((state) => state.model);
	const setModel = useStore((state) => state.setModel);
	const models = useStore((state) => state.models);
	const server = useStore((state) => state.server);
	const permissionMode = useStore((state) => state.permissionMode);
	const setPermissionMode = useStore((state) => state.setPermissionMode);

	const choices = agents.map(agentInfo).filter((info) => agentStateOf(info) === "ready" || info.name === agent);
	const modelIds = [...new Set([...(model === undefined ? [] : [model]), ...(models?.models ?? []).map((choice) => choice.id)])];
	const modes = server?.permissionModes ?? [];
	const currentMode = permissionMode ?? server?.permissionMode ?? "";
	const info = currentMode === "" ? undefined : permissionModeInfo(currentMode);

	return (
		<>
			<SectionTitle
				title="Defaults"
				description="What a new thread starts with. Each thread can still change these from its composer."
			/>
			<Card className="flex flex-col gap-4 p-4">
				<Field label="Executor" htmlFor="settings-executor" hint="Anvil's own agent, or an outside agent installed on this machine.">
					<Select
						id="settings-executor"
						value={agent ?? ""}
						onChange={(event) => setAgent(event.target.value === "" ? undefined : event.target.value)}
						wrapperClassName="w-full"
						className="w-full"
					>
						<option value="">Anvil agent</option>
						{choices.map((entry) => (
							<option key={entry.name} value={entry.name}>
								{agentTitle(entry)}
							</option>
						))}
					</Select>
				</Field>
				{agent === undefined ? (
					<Field label="Model" htmlFor="settings-model" hint="The model a new run starts with, as the gateway serves it.">
						<Select
							id="settings-model"
							value={model ?? ""}
							onChange={(event) => setModel(event.target.value === "" ? undefined : event.target.value)}
							disabled={modelIds.length === 0}
							wrapperClassName="w-full"
							className="w-full"
						>
							{modelIds.length === 0 ? <option value="">No models — connect one in the gateway console</option> : null}
							{modelIds.map((id) => (
								<option key={id} value={id}>
									{id}
								</option>
							))}
						</Select>
					</Field>
				) : null}
				<Field
					label="Permission mode"
					htmlFor="settings-permission"
					hint={info === undefined ? "How much a run may do without asking." : `${info.label} — ${info.description}`}
				>
					<Select
						id="settings-permission"
						value={currentMode}
						onChange={(event) => setPermissionMode(event.target.value === "" ? undefined : event.target.value)}
						wrapperClassName="w-full"
						className="w-full"
					>
						{modes.map((mode) => (
							<option key={mode} value={mode}>
								{permissionModeInfo(mode).label}
							</option>
						))}
					</Select>
				</Field>
			</Card>
		</>
	);
}

function WorkspaceSettings() {
	const currentProject = useStore((state) => state.currentProject);
	const server = useStore((state) => state.server);
	const onboarding = useStore((state) => state.onboarding);
	const gatewayRunning = useStore((state) => state.gatewayRunning);
	const setAddProjectOpen = useStore((state) => state.setAddProjectOpen);
	const setPage = useStore((state) => state.setPage);
	const name = currentProject?.name ?? server?.project?.name ?? "Workspace";
	const path = currentProject?.path ?? server?.project?.path ?? server?.cwd ?? "";
	const gatewayUrl = onboarding?.gateway.url ?? "";
	const running = gatewayRunning === true;

	return (
		<>
			<SectionTitle title="Workspace" description="The project this window works in, and where its models come from." />
			<Card className="flex flex-col gap-4 p-4">
				<div className="flex items-start gap-3">
					<FolderGit2 className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden />
					<div className="min-w-0 flex-1">
						<p className="truncate text-sm font-medium text-fg">{name}</p>
						<p className="mt-0.5 truncate font-mono text-[11px] text-fg-subtle" title={path}>
							{path}
						</p>
					</div>
				</div>
				<div className="flex items-center gap-2 border-t border-line/70 pt-3 text-xs text-fg-muted">
					<NetworkIcon className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
					<span className="min-w-0 flex-1 truncate">
						Model gateway{" "}
						<span className="font-mono text-[11px] text-fg-subtle">{gatewayUrl === "" ? "not configured" : gatewayUrl}</span>
					</span>
					<Badge tone={running ? "success" : "neutral"} size="xs" dot>
						{running ? "Running" : "Offline"}
					</Badge>
				</div>
				<div className="flex flex-wrap items-center gap-2 border-t border-line/70 pt-3">
					<Button variant="secondary" size="sm" icon={FolderGit2} onClick={() => setAddProjectOpen(true)}>
						Add project…
					</Button>
					<Button variant="secondary" size="sm" icon={Network} onClick={() => setPage("gateway")}>
						Gateway console
					</Button>
					<Button variant="ghost" size="sm" icon={Sparkles} onClick={() => setPage("automations")}>
						Automations
					</Button>
				</div>
			</Card>
		</>
	);
}

function AboutSettings() {
	return (
		<>
			<SectionTitle title="About" description="Anvil brings an agent kernel, a model gateway and a desktop control plane together." />
			<Card className="flex flex-col gap-3 p-4 text-xs leading-relaxed text-fg-muted">
				<div className="flex items-center gap-2">
					<Bot className="size-4 text-accent-fg" aria-hidden />
					<span className="text-sm font-medium text-fg">Anvil</span>
					<Badge tone="accent" size="xs">
						0.2.0
					</Badge>
				</div>
				<p>
					Threads work in your project folders — each in its own git worktree when you want — and every model call can go
					through the local gateway, which pools your own keys and fails over on rate limits.
				</p>
				<div className="flex flex-wrap items-center gap-2 border-t border-line/70 pt-3">
					<a
						href="https://github.com/RickFang666/anvil"
						target="_blank"
						rel="noreferrer"
						className="inline-flex items-center gap-1 rounded-md text-xs font-medium text-accent-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
					>
						github.com/RickFang666/anvil
						<ArrowUpRight className="size-3.5" aria-hidden />
					</a>
					<Button
						variant="ghost"
						size="xs"
						icon={RefreshCw}
						onClick={() => window.location.reload()}
						className="ml-auto"
						title="Reload the client"
					>
						Reload
					</Button>
				</div>
			</Card>
		</>
	);
}

/**
 * The settings page: a narrow section list beside the controls. Every control writes the same
 * persisted store setting the composer reads, so a change here shows up in the next thread at once.
 */
export function SettingsView() {
	const [section, setSection] = useState<SectionId>("composer");
	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
			<nav
				aria-label="Settings sections"
				className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-surface-1/50 px-2 py-2 sm:w-52 sm:flex-col sm:border-r sm:border-b-0 sm:px-2 sm:py-3"
			>
				{SECTIONS.map((entry) => {
					const Icon = entry.icon;
					const active = entry.id === section;
					return (
						<button
							key={entry.id}
							type="button"
							aria-current={active ? "page" : undefined}
							onClick={() => setSection(entry.id)}
							className={cn(
								"flex shrink-0 items-center gap-2 rounded-control px-2.5 py-1.5 text-left text-[13px] transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
								active ? "bg-surface-3/80 font-medium text-fg shadow-card ring-1 ring-accent/25" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
							)}
						>
							<Icon className={cn("size-3.5 shrink-0", active ? "text-accent-fg" : "text-fg-subtle")} aria-hidden />
							{entry.label}
						</button>
					);
				})}
			</nav>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-5 sm:px-6">
					{section === "composer" ? <ComposerSettings /> : null}
					{section === "defaults" ? <DefaultsSettings /> : null}
					{section === "workspace" ? <WorkspaceSettings /> : null}
					{section === "about" ? <AboutSettings /> : null}
				</div>
			</div>
		</div>
	);
}
