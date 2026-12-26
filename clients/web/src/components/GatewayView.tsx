import { useState, type ReactNode } from "react";
import {
	Activity,
	Bot,
	Braces,
	ChartColumn,
	ChevronDown,
	ChevronUp,
	CircleCheck,
	Gauge,
	Info,
	KeyRound,
	Layers,
	Network,
	Pencil,
	Play,
	Plus,
	RefreshCw,
	RotateCcw,
	Route,
	Save,
	Sparkles,
	Terminal,
	Trash,
	TriangleAlert,
	type LucideIcon,
} from "lucide-react";
import type {
	AgentRouteView,
	GatewayAccountInput,
	GatewayAccountView,
	GatewayAgentsView,
	GatewayConfigInput,
	GatewayConfigSaveResult,
	GatewayConfigView,
	GatewayGroupTarget,
	GatewayGroupView,
	GatewayPoolAccountView,
	GatewayPoolView,
	GatewayQuotaStateView,
	GatewayQuotaView,
	GatewayTokenView,
	GatewayUsageEntry,
	GatewayUsageView,
	ProviderPresetView,
	RestoreAgentResult,
	RouteAgentResult,
} from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { messageOf, useLoad } from "../hooks.ts";
import { useStore } from "../store.ts";
import {
	Badge,
	Banner,
	Button,
	Card,
	Chip,
	ConfirmDialog,
	EmptyState,
	ErrorNote,
	Field,
	IconButton,
	Input,
	Loading,
	Modal,
	Select,
	StatTile,
	TabPanel,
	Tabs,
	TableWrap,
	Td,
	Th,
	Tr,
	cn,
	type TabItem,
} from "./ui.tsx";

const PROTOCOLS = [
	"anthropic-messages",
	"openai-chat-completions",
	"openai-responses",
	"gemini-generate-content",
	"bedrock-converse",
	"cohere-chat",
	"mistral-chat",
] as const;

const STRATEGIES = ["order", "round-robin", "least-used", "weighted"] as const;

const STRATEGY_HINTS: Record<string, string> = {
	order: "Try accounts in the order they are listed.",
	"round-robin": "Rotate through the accounts in turn.",
	"least-used": "Prefer the account with the fewest requests so far.",
	weighted: "Split traffic by each account's weight.",
};

const QUOTA_WINDOWS = ["minute", "hour", "day", "week"] as const;

/** Colours of the usage share bar, one per account in turn. */
const SHARE_COLORS = ["#f59e0b", "#34d399", "#38bdf8", "#a78bfa", "#fb7185", "#fb923c", "#2dd4bf", "#e879f9", "#a3e635", "#94a3b8"];

const AGENT_ICONS: Record<string, LucideIcon> = {
	claude: Sparkles,
	codex: Terminal,
	gemini: Bot,
	opencode: Braces,
};

type GatewayTab = "agents" | "accounts" | "routing" | "usage";

/** A one-line outcome of a save, shown above the tabs until dismissed or replaced. */
interface Flash {
	tone: "ok" | "warn" | "error";
	text: string;
}

/** Drops the two UI-only fields so a view can be sent back as an input unchanged. */
function stripView(account: GatewayAccountView): Omit<GatewayAccountView, "hasKey" | "hasInlineKey"> {
	const { hasKey: _hasKey, hasInlineKey: _hasInlineKey, ...rest } = account;
	return rest;
}

function numberText(value: number | undefined): string {
	return value === undefined ? "" : String(value);
}

/** Reads a positive number a form field holds; an empty field is `undefined`, a bad one an error. */
function parsePositive(text: string, label: string, integer = false): { value?: number; error?: string } {
	const trimmed = text.trim();
	if (trimmed === "") return {};
	const value = Number(trimmed);
	if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
		return { error: `${label} must be a positive ${integer ? "whole number" : "number"}.` };
	}
	return { value };
}

function parseAliases(text: string): { value?: Record<string, string>; error?: string } {
	const value: Record<string, string> = {};
	for (const part of text.split(",")) {
		const item = part.trim();
		if (item === "") continue;
		const at = item.indexOf("=");
		const name = at === -1 ? "" : item.slice(0, at).trim();
		const model = at === -1 ? "" : item.slice(at + 1).trim();
		if (name === "" || model === "") return { error: `Alias "${item}" must look like name=model.` };
		value[name] = model;
	}
	return { value };
}

function aliasesText(aliases: Record<string, string> | undefined): string {
	return Object.entries(aliases ?? {})
		.map(([name, model]) => `${name}=${model}`)
		.join(", ");
}

function quotaText(quota: GatewayQuotaView): string {
	const window = quota.window ?? (quota.windowSeconds === undefined ? "" : `${quota.windowSeconds}s`);
	const parts: string[] = [];
	if (quota.maxTokens !== undefined) parts.push(`${quota.maxTokens.toLocaleString()} tok`);
	if (quota.maxRequests !== undefined) parts.push(`${quota.maxRequests.toLocaleString()} req`);
	return `quota ${parts.join(" / ")}${window === "" ? "" : ` per ${window}`}`;
}

function coolingText(coolingUntil: number): string {
	if (coolingUntil <= 0) return "—";
	const remaining = Math.ceil((coolingUntil - Date.now()) / 1000);
	return remaining > 0 ? `${remaining}s` : "—";
}

/**
 * The gateway console: the agents that can be pointed at the gateway, the accounts it routes over,
 * its routing strategy and live pool, and what it has spent. Config edits work without a running
 * gateway; the live panels say so when it is offline.
 */
export function GatewayView() {
	const cwd = useStore((state) => state.server?.cwd);
	const [tab, setTab] = useState<GatewayTab>("agents");
	const [tick, setTick] = useState(0);
	const [flash, setFlash] = useState<Flash>();
	const [reloading, setReloading] = useState(false);
	// Both reads share one refresh tick so the status pill, the accounts and the agent files never disagree.
	// The workspace is part of the key: switching projects reloads the console for the new project.
	const config = useLoad((signal) => client.gatewayConfig(signal), `config:${cwd ?? ""}:${tick}`);
	const agents = useLoad((signal) => client.gatewayAgents(signal), `agents:${cwd ?? ""}:${tick}`);

	const refresh = () => setTick((value) => value + 1);
	const running = config.data?.running ?? agents.data?.running;
	const gatewayUrl = config.data?.gatewayUrl ?? agents.data?.gatewayUrl;
	const busy = config.loading || agents.loading;

	const saved = (result: GatewayConfigSaveResult) => {
		setFlash(
			result.applied
				? { tone: "ok", text: "Saved — applied live" }
				: { tone: "warn", text: "Saved — restart the gateway to apply" },
		);
		refresh();
	};

	const reloadGateway = async () => {
		setReloading(true);
		try {
			const result = await client.reloadGateway();
			setFlash(
				result.applied
					? { tone: "ok", text: "Gateway reloaded — it is using the config file now" }
					: { tone: "warn", text: result.message ?? "The gateway could not reload; restart it to apply the change" },
			);
			refresh();
		} catch (error) {
			setFlash({ tone: "error", text: messageOf(error) });
		} finally {
			setReloading(false);
		}
	};

	const status =
		running === undefined
			? { label: busy ? "Checking…" : "Unknown", tone: "neutral" as const, pulse: busy }
			: running
				? { label: "Running", tone: "success" as const, pulse: false }
				: { label: "Offline", tone: "neutral" as const, pulse: false };

	// The tab id stays "agents" for links and saved state; the label says what it configures — model routes,
	// not the coding agents the composer's executor picker lists.
	const tabs: TabItem<GatewayTab>[] = [
		{ id: "agents", label: "Routes", icon: Bot, ...(agents.data === undefined ? {} : { badge: agents.data.agents.length }) },
		{ id: "accounts", label: "Accounts", icon: KeyRound, ...(config.data === undefined ? {} : { badge: config.data.accounts.length }) },
		{ id: "routing", label: "Routing", icon: Route },
		{ id: "usage", label: "Usage", icon: ChartColumn },
	];

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-0">
			<div className="shrink-0 border-b border-line bg-surface-1/40">
				<div className="mx-auto flex w-full max-w-5xl flex-col px-4 sm:px-6">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-4 pb-3">
						<div className="flex min-w-0 items-center gap-2.5">
							<span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/30 bg-accent/10 text-accent-fg">
								<Network className="size-4.5" aria-hidden />
							</span>
							<div className="min-w-0">
								<div className="flex items-center gap-2">
									<h1 className="text-base leading-6 font-semibold tracking-tight text-fg">Gateway</h1>
									<Badge tone={status.tone} dot pulse={status.pulse}>
										{status.label}
									</Badge>
								</div>
								<p
									className="mt-0.5 truncate font-mono text-[11px] leading-4 text-fg-subtle"
									title={gatewayUrl}
								>
									{gatewayUrl ?? "No gateway attached to this UI"}
								</p>
							</div>
						</div>
						<div className="ml-auto flex shrink-0 items-center gap-1.5">
							{running === true ? (
								<Button
									variant="secondary"
									size="sm"
									icon={RotateCcw}
									loading={reloading}
									onClick={() => void reloadGateway()}
									title="Reload the gateway config"
								>
									Reload
								</Button>
							) : null}
							<IconButton
								label="Refresh gateway status"
								tooltip="Refresh"
								icon={RefreshCw}
								variant="secondary"
								onClick={refresh}
								disabled={busy}
								loading={busy}
							/>
						</div>
					</div>

					<div className="flex flex-col gap-2 pb-3 empty:hidden">
						{config.data !== undefined && !config.data.running ? (
							<Banner tone="warn" icon={Info}>
								{config.data.gatewayUrl === undefined ? (
									<p>
										This UI was started without a gateway, so live status, routing and usage are unavailable. You can still
										edit the accounts below; they are saved to{" "}
										<span className="font-mono break-all">{config.data.file}</span>.
									</p>
								) : (
									<p>
										The gateway at <span className="font-mono break-all">{config.data.gatewayUrl}</span> is offline. Start
										it with{" "}
										<code className="rounded bg-black/30 px-1 py-px font-mono text-amber-100">
											anvil gateway --cwd {cwd ?? "<dir>"}
										</code>{" "}
										— until then you can still edit the accounts below; they are saved to{" "}
										<span className="font-mono break-all">{config.data.file}</span> and apply once it runs.
									</p>
								)}
							</Banner>
						) : null}

						{config.error === undefined ? null : (
							<ErrorNote onRetry={refresh}>Could not read the gateway config: {config.error}</ErrorNote>
						)}

						{flash === undefined ? null : (
							<Banner
								tone={flash.tone === "ok" ? "success" : flash.tone === "warn" ? "warn" : "danger"}
								onDismiss={() => setFlash(undefined)}
							>
								{flash.text}
							</Banner>
						)}
					</div>

					<Tabs
						ariaLabel="Gateway console sections"
						idPrefix="gateway"
						tabs={tabs}
						value={tab}
						onChange={setTab}
					/>
				</div>
			</div>

			<div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
				<div className="mx-auto w-full max-w-5xl px-4 py-5 sm:px-6">
					<TabPanel idPrefix="gateway" tab={tab} className="animate-fade-in">
						{tab === "agents" ? (
							<AgentsTab data={agents.data} error={agents.error} loading={agents.loading} reload={refresh} />
						) : null}
						{tab === "accounts" ? (
							<AccountsTab
								config={config.data}
								error={config.error}
								loading={config.loading}
								reload={refresh}
								onSaved={saved}
							/>
						) : null}
						{tab === "routing" ? (
							<RoutingTab
								config={config.data}
								error={config.error}
								loading={config.loading}
								running={running === true}
								reload={refresh}
								onSaved={saved}
							/>
						) : null}
						{tab === "usage" ? <UsageTab running={running === true} hasGateway={gatewayUrl !== undefined} /> : null}
					</TabPanel>
				</div>
			</div>
		</div>
	);
}

/* ────────────────────────────── Agents ────────────────────────────── */

type AgentOutcome =
	| { kind: "route"; value: RouteAgentResult }
	| { kind: "restore"; value: RestoreAgentResult };

function OutcomeBlock({ outcome }: { outcome: AgentOutcome }) {
	if (outcome.kind === "route") {
		const { result } = outcome.value;
		return (
			<div className="rounded-control border border-line bg-surface-0/70 p-3 text-[11px] leading-relaxed">
				<p className="flex items-center gap-1.5 font-medium text-emerald-300">
					<CircleCheck className="size-3.5 shrink-0" aria-hidden />
					Routed through the gateway
				</p>
				<ul className="mt-2 flex flex-col gap-0.5 text-fg">
					{result.settings.map((line) => (
						<li key={line} className="font-mono break-words">
							{line}
						</li>
					))}
				</ul>
				{result.notes.length === 0 ? null : (
					<ul className="mt-2 flex flex-col gap-0.5 text-amber-200/90">
						{result.notes.map((line) => (
							<li key={line} className="break-words">
								Note: {line}
							</li>
						))}
					</ul>
				)}
				<ul className="mt-2 flex flex-col gap-0.5 text-fg-subtle">
					{result.files.map((file) => (
						<li key={file.file} className="font-mono break-all">
							{file.created ? "created" : "wrote"} {file.file}
							{file.backup === undefined ? "" : ` (backup ${file.backup})`}
						</li>
					))}
				</ul>
			</div>
		);
	}
	const { result } = outcome.value;
	return (
		<div className="rounded-control border border-line bg-surface-0/70 p-3 text-[11px] leading-relaxed">
			<p className="flex items-center gap-1.5 font-medium text-emerald-300">
				<CircleCheck className="size-3.5 shrink-0" aria-hidden />
				Restored
			</p>
			{result.restored.length === 0 && result.removed.length === 0 ? (
				<p className="mt-1.5 text-fg-subtle">Nothing was changed.</p>
			) : null}
			<ul className="mt-2 flex flex-col gap-0.5 text-fg">
				{result.restored.map((entry) => (
					<li key={entry.file} className="font-mono break-all">
						restored {entry.file} from {entry.backup}
					</li>
				))}
				{result.removed.map((file) => (
					<li key={file} className="font-mono break-all">
						removed {file}
					</li>
				))}
			</ul>
		</div>
	);
}

function AgentCard({ agent, models, online }: { agent: AgentRouteView; models: string[]; online: boolean }) {
	const [choice, setChoice] = useState("");
	const [routed, setRouted] = useState(agent.routed);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const [outcome, setOutcome] = useState<AgentOutcome>();
	// An empty choice means "the first model the gateway serves"; with no models at all the text input wins.
	const model = models.length === 0 ? choice : models.includes(choice) ? choice : models[0];
	const Icon = AGENT_ICONS[agent.name] ?? Bot;

	const act = async (kind: "route" | "restore") => {
		if (kind === "route" && model.trim() === "") {
			setError("Choose or type a model first.");
			return;
		}
		setBusy(true);
		setError(undefined);
		try {
			if (kind === "route") {
				const value = await client.routeGatewayAgent(agent.name, model.trim());
				setOutcome({ kind: "route", value });
				const next = value.agents.find((entry) => entry.name === agent.name);
				if (next !== undefined) setRouted(next.routed);
			} else {
				const value = await client.restoreGatewayAgent(agent.name);
				setOutcome({ kind: "restore", value });
				const next = value.agents.find((entry) => entry.name === agent.name);
				if (next !== undefined) setRouted(next.routed);
			}
		} catch (cause) {
			setError(messageOf(cause));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Card className="flex flex-col p-4 transition-colors duration-150 hover:border-line-strong">
			<div className="flex items-start gap-3">
				<span
					className={cn(
						"flex size-9 shrink-0 items-center justify-center rounded-control border",
						routed ? "border-accent/30 bg-accent/10 text-accent-fg" : "border-line bg-surface-2 text-fg-subtle",
					)}
				>
					<Icon className="size-4" aria-hidden />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<h3 className="text-sm font-medium text-fg">{agent.title}</h3>
						<span className="font-mono text-[11px] text-fg-subtle">{agent.name}</span>
					</div>
					<div className="mt-1.5">
						<Badge tone={routed ? "success" : "neutral"} dot size="xs">
							{routed ? "Routed" : "Not routed"}
						</Badge>
					</div>
				</div>
			</div>

			<div className="mt-3 rounded-control border border-line/80 bg-surface-0/60 px-2.5 py-2">
				<p className="mb-1 text-[10px] font-medium tracking-wider text-fg-subtle uppercase">Config files</p>
				<ul className="flex flex-col gap-0.5">
					{agent.files.map((file) => (
						<li key={file} className="truncate font-mono text-[11px] text-fg-muted" title={file}>
							{file}
						</li>
					))}
				</ul>
			</div>

			<div className="mt-3 flex flex-1 flex-col justify-end gap-2.5">
				<div className="flex flex-wrap items-center gap-2">
					{models.length === 0 ? (
						<Input
							value={choice}
							onChange={(event) => setChoice(event.target.value)}
							placeholder="model id"
							aria-label={`Model for ${agent.title}`}
							className="min-w-0 flex-1 basis-40"
						/>
					) : (
						<Select
							value={model}
							onChange={(event) => setChoice(event.target.value)}
							aria-label={`Model for ${agent.title}`}
							title="The model this agent asks the gateway for"
							wrapperClassName="min-w-0 flex-1 basis-40"
							className="font-mono"
						>
							{models.map((id) => (
								<option key={id} value={id}>
									{id}
								</option>
							))}
						</Select>
					)}
					<Button
						variant="primary"
						size="sm"
						icon={Play}
						loading={busy}
						onClick={() => void act("route")}
						disabled={busy || !online || model.trim() === ""}
						title={online ? "Point this agent's configuration at the gateway" : "Start the gateway to route an agent"}
					>
						{busy ? "Working…" : "Route"}
					</Button>
					{routed ? (
						<Button
							variant="secondary"
							size="sm"
							icon={RotateCcw}
							onClick={() => void act("restore")}
							disabled={busy}
							title="Put back what the route changed"
						>
							Restore
						</Button>
					) : null}
				</div>
				{error === undefined ? null : <ErrorNote>{error}</ErrorNote>}
				{outcome === undefined ? null : <OutcomeBlock outcome={outcome} />}
			</div>
		</Card>
	);
}

function AgentsTab({
	data,
	error,
	loading,
	reload,
}: {
	data?: GatewayAgentsView;
	error?: string;
	loading: boolean;
	reload: () => void;
}) {
	if (error !== undefined) return <ErrorNote onRetry={reload}>{error}</ErrorNote>;
	if (data === undefined) {
		return loading ? <Loading label="Loading agents…" /> : <EmptyState icon={Bot} title="No agent information" />;
	}
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<div className="flex flex-col gap-1.5">
				<p className="max-w-3xl text-[13px] leading-relaxed text-fg-muted">
					Point an installed coding agent at this gateway. Anvil only changes the settings that name the gateway and the
					model, and keeps a backup so Restore puts the agent back.
				</p>
				{data.running ? null : (
					<p className="flex items-start gap-1.5 text-xs text-amber-200/90">
						<TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
						<span>
							The gateway is offline, so routing is disabled until it runs.
							{data.models.length > 0 ? " Models come from the config file." : ""}
						</span>
					</p>
				)}
			</div>
			{data.agents.length === 0 ? (
				<EmptyState icon={Bot} title="No routable agents" description="This build knows no agent it can route." />
			) : (
				<div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
					{data.agents.map((agent) => (
						<AgentCard key={agent.name} agent={agent} models={data.models} online={data.running} />
					))}
				</div>
			)}
		</div>
	);
}

/* ────────────────────────────── Accounts ────────────────────────────── */

function AuthSummary({ account }: { account: GatewayAccountView }) {
	const lines: ReactNode[] = [];
	if (account.apiKeyEnv !== undefined && account.apiKeyEnv !== "") {
		lines.push(
			<span key="env" className="flex min-w-0 items-center gap-1.5">
				<span className="font-mono break-all text-fg-muted">{account.apiKeyEnv}</span>
				<Badge tone={account.hasKey ? "success" : "warn"} size="xs">
					{account.hasKey ? "Set" : "Missing"}
				</Badge>
			</span>,
		);
	}
	if (account.hasInlineKey) {
		lines.push(
			<Badge key="inline" tone="neutral" size="xs" title="The key is stored inline in the config file">
				Inline key
			</Badge>,
		);
	}
	if (account.tokenCommand !== undefined) {
		const command = [account.tokenCommand.command, ...account.tokenCommand.args].join(" ");
		lines.push(
			<span key="command" className="font-mono break-all text-fg-muted" title={command}>
				tokenCommand: {account.tokenCommand.command}
			</span>,
		);
	}
	if (account.login !== undefined) {
		lines.push(
			<span key="login" className="font-mono break-all text-fg-muted" title={account.login.deviceUrl}>
				login: {account.login.clientId}
			</span>,
		);
	}
	if (lines.length === 0) {
		lines.push(
			<Badge key="none" tone="warn" size="xs">
				No key source
			</Badge>,
		);
	}
	return (
		<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[11px]">
			<span className="text-fg-subtle">Auth</span>
			{lines}
		</div>
	);
}

function AccountCard({
	account,
	busy,
	onEdit,
	onDelete,
}: {
	account: GatewayAccountView;
	busy: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	const meta: string[] = [];
	if (account.weight !== undefined) meta.push(`weight ${account.weight}`);
	if (account.maxConcurrent !== undefined) meta.push(`maxConcurrent ${account.maxConcurrent}`);
	if (account.quota !== undefined) meta.push(quotaText(account.quota));
	for (const [name, model] of Object.entries(account.aliases ?? {})) meta.push(`alias ${name} → ${model}`);

	return (
		<Card className="flex flex-col gap-3 p-4 transition-colors duration-150 hover:border-line-strong">
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-line bg-surface-2 text-fg-muted">
							<KeyRound className="size-3.5" aria-hidden />
						</span>
						<h3 className="min-w-0 truncate text-sm font-medium text-fg" title={account.id}>
							{account.id}
						</h3>
						<span className="shrink-0 text-[11px] text-fg-muted">{account.provider}</span>
					</div>
					<p className="mt-1.5 truncate font-mono text-[11px] text-fg-subtle" title={account.baseUrl}>
						{account.baseUrl}
					</p>
				</div>
				<div className="flex shrink-0 items-center gap-0.5">
					<Button
						variant="secondary"
						size="sm"
						icon={Pencil}
						onClick={onEdit}
						disabled={busy}
						title={`Edit ${account.id}`}
						aria-label={`Edit ${account.id}`}
					>
						<span className="hidden sm:inline">Edit</span>
					</Button>
					<Button
						variant="danger-ghost"
						size="sm"
						icon={Trash}
						onClick={onDelete}
						disabled={busy}
						title={`Delete ${account.id}`}
						aria-label={`Delete ${account.id}`}
					>
						<span className="hidden sm:inline">Delete</span>
					</Button>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-1.5">
				<Chip>{account.protocol}</Chip>
				{account.auth === undefined ? null : <Chip>auth {account.auth}</Chip>}
			</div>

			<div className="flex flex-wrap gap-1.5">
				{account.models.map((model) => (
					<Chip key={model} className="text-fg">
						{model}
					</Chip>
				))}
			</div>

			<AuthSummary account={account} />

			{meta.length === 0 ? null : (
				<div className="flex flex-wrap gap-1.5 border-t border-line/70 pt-3">
					{meta.map((item) => (
						<span key={item} className="rounded-[5px] bg-surface-2/70 px-1.5 py-0.5 text-[11px] text-fg-muted">
							{item}
						</span>
					))}
				</div>
			)}
		</Card>
	);
}

interface AccountFormProps {
	original?: GatewayAccountView;
	presets: ProviderPresetView[];
	busy: boolean;
	error?: string;
	onCancel: () => void;
	onSubmit: (input: GatewayAccountInput) => void;
}

function FormSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
	return (
		<section className="min-w-0 rounded-card border border-line/80 bg-surface-0/40 p-3.5">
			<div className="mb-3">
				<h3 className="text-[11px] font-semibold tracking-wider text-fg-muted uppercase">{title}</h3>
				{hint === undefined ? null : <p className="mt-0.5 text-[11px] leading-snug text-fg-subtle">{hint}</p>}
			</div>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{children}</div>
		</section>
	);
}

/**
 * The add/edit dialog: picking a preset fills where the provider answers and the key variable it
 * reads. The dialog keeps its footer fixed so Save and Cancel stay reachable while the form scrolls.
 */
function AccountForm({ original, presets, busy, error, onCancel, onSubmit }: AccountFormProps) {
	const quota = original?.quota;
	const namedWindow =
		quota?.window !== undefined && (QUOTA_WINDOWS as readonly string[]).includes(quota.window) ? quota.window : undefined;
	const customWindow = quota !== undefined && namedWindow === undefined && quota.windowSeconds !== undefined;

	const [presetId, setPresetId] = useState("");
	// `undefined` until a preset is picked; `{}` means a preset with no auth or headers of its own was picked.
	const [presetExtra, setPresetExtra] = useState<{ auth?: string; headers?: Record<string, string> }>();
	const [id, setId] = useState(original?.id ?? "");
	const [provider, setProvider] = useState(original?.provider ?? "");
	const [protocol, setProtocol] = useState(original?.protocol ?? PROTOCOLS[0]);
	const [baseUrl, setBaseUrl] = useState(original?.baseUrl ?? "");
	const [models, setModels] = useState((original?.models ?? []).join(", "));
	const [apiKeyEnv, setApiKeyEnv] = useState(original?.apiKeyEnv ?? "");
	const [apiKey, setApiKey] = useState("");
	const [weight, setWeight] = useState(numberText(original?.weight));
	const [maxConcurrent, setMaxConcurrent] = useState(numberText(original?.maxConcurrent));
	const [quotaWindow, setQuotaWindow] = useState<string>(namedWindow ?? (customWindow ? "custom" : ""));
	const [quotaSeconds, setQuotaSeconds] = useState(numberText(quota?.windowSeconds));
	const [quotaMaxTokens, setQuotaMaxTokens] = useState(numberText(quota?.maxTokens));
	const [quotaMaxRequests, setQuotaMaxRequests] = useState(numberText(quota?.maxRequests));
	const [aliases, setAliases] = useState(aliasesText(original?.aliases));
	const [localError, setLocalError] = useState<string>();

	const message = error ?? localError;
	const protocolChoices = (PROTOCOLS as readonly string[]).includes(protocol) ? [...PROTOCOLS] : [protocol, ...PROTOCOLS];
	const formId = "gateway-account-form";

	const pickPreset = (value: string) => {
		setPresetId(value);
		const preset = presets.find((entry) => entry.id === value);
		if (preset === undefined) {
			setPresetExtra(undefined);
			return;
		}
		setProvider(preset.id);
		setProtocol(preset.protocol);
		setBaseUrl(preset.baseUrl);
		setApiKeyEnv(preset.apiKeyEnv);
		setPresetExtra({
			...(preset.auth === undefined ? {} : { auth: preset.auth }),
			...(preset.headers === undefined ? {} : { headers: preset.headers }),
		});
		// A new account takes the preset's id when none was typed; an edited one keeps its own.
		setId((current) => (current.trim() === "" ? preset.id : current));
	};

	const build = (): { input: GatewayAccountInput } | { error: string } => {
		if (id.trim() === "") return { error: "The account needs an id." };
		if (provider.trim() === "") return { error: "The account needs a provider." };
		if (baseUrl.trim() === "") return { error: "The account needs a base URL." };
		const modelList = models
			.split(",")
			.map((part) => part.trim())
			.filter((part) => part !== "");
		if (modelList.length === 0) return { error: "List at least one model id, separated by commas." };

		const parsedAliases = parseAliases(aliases);
		if (parsedAliases.error !== undefined) return { error: parsedAliases.error };
		const parsedWeight = parsePositive(weight, "Weight", true);
		if (parsedWeight.error !== undefined) return { error: parsedWeight.error };
		const parsedConcurrent = parsePositive(maxConcurrent, "Max concurrent", true);
		if (parsedConcurrent.error !== undefined) return { error: parsedConcurrent.error };

		let parsedQuota: GatewayQuotaView | undefined;
		if (quotaWindow !== "") {
			const tokens = parsePositive(quotaMaxTokens, "Quota max tokens");
			if (tokens.error !== undefined) return { error: tokens.error };
			const requests = parsePositive(quotaMaxRequests, "Quota max requests");
			if (requests.error !== undefined) return { error: requests.error };
			const seconds = quotaWindow === "custom" ? parsePositive(quotaSeconds, "Quota window seconds") : {};
			if (seconds.error !== undefined) return { error: seconds.error };
			if (tokens.value === undefined && requests.value === undefined) {
				return { error: "A quota needs a max tokens, a max requests, or both." };
			}
			if (quotaWindow === "custom" && seconds.value === undefined) {
				return { error: "Enter the quota window in seconds." };
			}
			parsedQuota = {
				...(quotaWindow === "custom" ? { windowSeconds: seconds.value } : { window: quotaWindow }),
				...(tokens.value === undefined ? {} : { maxTokens: tokens.value }),
				...(requests.value === undefined ? {} : { maxRequests: requests.value }),
			};
		}

		// Start from what the original account carried so fields the form does not edit (auth, headers,
		// tokenCommand, login) survive an edit untouched.
		const base: GatewayAccountInput = original === undefined ? { id: "", provider: "", protocol: "", baseUrl: "", models: [] } : stripView(original);
		const next: GatewayAccountInput = {
			...base,
			id: id.trim(),
			provider: provider.trim(),
			protocol,
			baseUrl: baseUrl.trim(),
			models: modelList,
		};

		const envName = apiKeyEnv.trim();
		if (envName === "") delete next.apiKeyEnv;
		else next.apiKeyEnv = envName;

		if (parsedWeight.value === undefined) delete next.weight;
		else next.weight = parsedWeight.value;

		if (parsedConcurrent.value === undefined) delete next.maxConcurrent;
		else next.maxConcurrent = parsedConcurrent.value;

		if (parsedQuota === undefined) delete next.quota;
		else next.quota = parsedQuota;

		const aliasMap = parsedAliases.value ?? {};
		if (Object.keys(aliasMap).length === 0) delete next.aliases;
		else next.aliases = aliasMap;

		// A blank key field keeps the environment key or the existing inline key.
		if (apiKey !== "") next.apiKey = apiKey;
		else delete next.apiKey;

		if (presetExtra !== undefined) {
			delete next.auth;
			delete next.headers;
			if (presetExtra.auth !== undefined) next.auth = presetExtra.auth as GatewayAccountInput["auth"];
			if (presetExtra.headers !== undefined) next.headers = presetExtra.headers;
		}

		return { input: next };
	};

	const submit = () => {
		const built = build();
		if ("error" in built) {
			setLocalError(built.error);
			return;
		}
		setLocalError(undefined);
		onSubmit(built.input);
	};

	return (
		<Modal
			open
			onClose={onCancel}
			busy={busy}
			size="lg"
			title={original === undefined ? "Add account" : `Edit ${original.id}`}
			description={
				original === undefined
					? "Pick a provider preset to fill the endpoint, protocol and key variable, then adjust anything the provider needs."
					: "Changes are written to .anvil/gateway.json. Leave the API key blank to keep the environment key or the existing inline key."
			}
			footer={
				<>
					{message === undefined ? null : (
						<p role="alert" className="mr-auto min-w-0 flex-1 basis-56 text-xs leading-relaxed break-words whitespace-pre-wrap text-red-300">
							{message}
						</p>
					)}
					<Button variant="secondary" size="md" onClick={onCancel} disabled={busy}>
						Cancel
					</Button>
					<Button type="submit" form={formId} variant="primary" size="md" icon={Save} loading={busy}>
						{busy ? "Saving…" : "Save account"}
					</Button>
				</>
			}
		>
			<form
				id={formId}
				className="flex flex-col gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					submit();
				}}
			>
				<FormSection title="Provider" hint="Where the account sends requests and which wire protocol it speaks.">
					<Field label="Provider preset" hint="Fills provider, protocol, base URL and API key variable." className="sm:col-span-2">
						<Select value={presetId} onChange={(event) => pickPreset(event.target.value)} size="md">
							<option value="">Custom / pick a provider</option>
							{presets.map((preset) => (
								<option key={preset.id} value={preset.id}>
									{preset.id} — {preset.protocol}
								</option>
							))}
						</Select>
					</Field>
					<Field label="Account id">
						<Input value={id} onChange={(event) => setId(event.target.value)} placeholder="anthropic" size="md" />
					</Field>
					<Field label="Provider">
						<Input value={provider} onChange={(event) => setProvider(event.target.value)} placeholder="anthropic" size="md" />
					</Field>
					<Field label="Protocol">
						<Select value={protocol} onChange={(event) => setProtocol(event.target.value)} size="md">
							{protocolChoices.map((value) => (
								<option key={value} value={value}>
									{value}
								</option>
							))}
						</Select>
					</Field>
					<Field label="Base URL">
						<Input
							value={baseUrl}
							onChange={(event) => setBaseUrl(event.target.value)}
							placeholder="https://api.anthropic.com"
							size="md"
							className="font-mono"
						/>
					</Field>
				</FormSection>

				<FormSection title="Models & aliases" hint="Model ids this account serves; aliases let clients ask for a short name.">
					<Field label="Models" hint="Comma-separated model ids." className="sm:col-span-2">
						<Input
							value={models}
							onChange={(event) => setModels(event.target.value)}
							placeholder="claude-sonnet-4-5, claude-haiku-4-5"
							size="md"
							className="font-mono"
						/>
					</Field>
					<Field label="Aliases" hint="Comma-separated name=model pairs." className="sm:col-span-2">
						<Input
							value={aliases}
							onChange={(event) => setAliases(event.target.value)}
							placeholder="fast=claude-sonnet-4-5, smart=claude-opus-4-1"
							size="md"
							className="font-mono"
						/>
					</Field>
				</FormSection>

				<FormSection title="Authentication" hint="The key stays in the environment unless you paste one here.">
					<Field label="API key env">
						<Input
							value={apiKeyEnv}
							onChange={(event) => setApiKeyEnv(event.target.value)}
							placeholder="ANTHROPIC_API_KEY"
							size="md"
							className="font-mono"
						/>
					</Field>
					<Field label="API key" hint="Stored inline in gateway.json when filled.">
						<Input
							type="password"
							autoComplete="off"
							value={apiKey}
							onChange={(event) => setApiKey(event.target.value)}
							placeholder={original?.hasInlineKey === true ? "Leave blank to keep the existing inline key" : "Leave blank to use the environment variable"}
							size="md"
						/>
					</Field>
				</FormSection>

				<FormSection title="Limits & quota" hint="Optional caps on concurrency and spend per window.">
					<Field label="Weight" hint="Share of traffic under weighted routing.">
						<Input inputMode="numeric" value={weight} onChange={(event) => setWeight(event.target.value)} placeholder="1" size="md" />
					</Field>
					<Field label="Max concurrent" hint="Requests in flight at once.">
						<Input
							inputMode="numeric"
							value={maxConcurrent}
							onChange={(event) => setMaxConcurrent(event.target.value)}
							placeholder="No limit"
							size="md"
						/>
					</Field>
					<Field label="Quota window">
						<Select value={quotaWindow} onChange={(event) => setQuotaWindow(event.target.value)} size="md">
							<option value="">No quota</option>
							{QUOTA_WINDOWS.map((value) => (
								<option key={value} value={value}>
									{value}
								</option>
							))}
							{customWindow ? <option value="custom">custom (seconds)</option> : null}
						</Select>
					</Field>
					{quotaWindow === "custom" ? (
						<Field label="Quota window (seconds)">
							<Input
								inputMode="numeric"
								value={quotaSeconds}
								onChange={(event) => setQuotaSeconds(event.target.value)}
								placeholder="3600"
								size="md"
							/>
						</Field>
					) : null}
					<Field label="Quota max tokens">
						<Input
							inputMode="numeric"
							value={quotaMaxTokens}
							onChange={(event) => setQuotaMaxTokens(event.target.value)}
							placeholder="Optional"
							size="md"
						/>
					</Field>
					<Field label="Quota max requests">
						<Input
							inputMode="numeric"
							value={quotaMaxRequests}
							onChange={(event) => setQuotaMaxRequests(event.target.value)}
							placeholder="Optional"
							size="md"
						/>
					</Field>
				</FormSection>
			</form>
		</Modal>
	);
}

type Editing = { mode: "add" } | { mode: "edit"; account: GatewayAccountView };

function AccountsTab({
	config,
	error,
	loading,
	reload,
	onSaved,
}: {
	config?: GatewayConfigView;
	error?: string;
	loading: boolean;
	reload: () => void;
	onSaved: (result: GatewayConfigSaveResult) => void;
}) {
	const [editing, setEditing] = useState<Editing>();
	const [deleting, setDeleting] = useState<GatewayAccountView>();
	const [busy, setBusy] = useState(false);
	const [formError, setFormError] = useState<string>();
	const [deleteError, setDeleteError] = useState<string>();

	if (error !== undefined) return <ErrorNote onRetry={reload}>{error}</ErrorNote>;
	if (config === undefined) {
		return loading ? <Loading label="Loading accounts…" /> : <EmptyState icon={KeyRound} title="No gateway config" />;
	}

	const save = async (input: GatewayConfigInput) => {
		setBusy(true);
		setFormError(undefined);
		try {
			const result = await client.saveGatewayConfig(input);
			setEditing(undefined);
			onSaved(result);
		} catch (cause) {
			setFormError(messageOf(cause));
		} finally {
			setBusy(false);
		}
	};

	const submit = (input: GatewayAccountInput) => {
		const accounts = config.accounts.map(stripView);
		const at = editing?.mode === "edit" ? accounts.findIndex((entry) => entry.id === editing.account.id) : -1;
		const next = at === -1 ? [...accounts, input] : accounts.map((entry, index) => (index === at ? input : entry));
		void save({ route: config.route, cooldownSeconds: config.cooldownSeconds, accounts: next, groups: config.groups });
	};

	const confirmRemove = async () => {
		if (deleting === undefined) return;
		setBusy(true);
		setDeleteError(undefined);
		try {
			const accounts = config.accounts.filter((entry) => entry.id !== deleting.id).map(stripView);
			const result = await client.saveGatewayConfig({
				route: config.route,
				cooldownSeconds: config.cooldownSeconds,
				accounts,
				groups: config.groups,
			});
			if (editing?.mode === "edit" && editing.account.id === deleting.id) setEditing(undefined);
			setDeleting(undefined);
			onSaved(result);
		} catch (cause) {
			setDeleting(undefined);
			setDeleteError(messageOf(cause));
		} finally {
			setBusy(false);
		}
	};

	const openAdd = () => {
		setFormError(undefined);
		setDeleteError(undefined);
		setEditing({ mode: "add" });
	};

	return (
		<div className="flex min-w-0 flex-col gap-4">
			<div className="flex flex-wrap items-end justify-between gap-3">
				<div className="min-w-0">
					<h2 className="text-sm font-semibold tracking-tight text-fg">Accounts</h2>
					<p className="mt-1 text-xs leading-relaxed text-fg-muted">
						{config.exists
							? `${config.accounts.length} ${config.accounts.length === 1 ? "account" : "accounts"} in `
							: "No config file yet — saving creates "}
						<span className="font-mono break-all text-fg-subtle">{config.file}</span>
					</p>
				</div>
				<Button variant="primary" size="sm" icon={Plus} onClick={openAdd} disabled={busy || editing?.mode === "add"}>
					Add account
				</Button>
			</div>

			{deleteError === undefined ? null : (
				<Banner tone="danger" onDismiss={() => setDeleteError(undefined)}>
					{deleteError}
				</Banner>
			)}

			{config.accounts.length === 0 ? (
				<Card>
					<EmptyState
						icon={KeyRound}
						title="No accounts yet"
						description="Add one to serve models through the gateway."
						action={
							<Button variant="primary" size="sm" icon={Plus} onClick={openAdd}>
								Add account
							</Button>
						}
					/>
				</Card>
			) : (
				<div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
					{config.accounts.map((account) => (
						<AccountCard
							key={account.id}
							account={account}
							busy={busy}
							onEdit={() => {
								setFormError(undefined);
								setDeleteError(undefined);
								setEditing({ mode: "edit", account });
							}}
							onDelete={() => {
								setDeleteError(undefined);
								setDeleting(account);
							}}
						/>
					))}
				</div>
			)}

			{editing === undefined ? null : (
				<AccountForm
					key={editing.mode === "edit" ? `edit:${editing.account.id}` : "add"}
					original={editing.mode === "edit" ? editing.account : undefined}
					presets={config.presets}
					busy={busy}
					error={formError}
					onCancel={() => {
						if (busy) return;
						setEditing(undefined);
						setFormError(undefined);
					}}
					onSubmit={submit}
				/>
			)}

			<ConfirmDialog
				open={deleting !== undefined}
				title={`Delete account “${deleting?.id ?? ""}”?`}
				description="This removes the account from .anvil/gateway.json and saves the config. A running gateway reloads when it can; otherwise restart it to apply."
				confirmLabel="Delete account"
				cancelLabel="Keep account"
				tone="danger"
				busy={busy}
				onConfirm={() => void confirmRemove()}
				onCancel={() => {
					if (!busy) setDeleting(undefined);
				}}
			/>
		</div>
	);
}

/* ────────────────────────────── Routing ────────────────────────────── */

function RoutingForm({ config, onSaved }: { config: GatewayConfigView; onSaved: (result: GatewayConfigSaveResult) => void }) {
	const [route, setRoute] = useState(config.route);
	const [cooldown, setCooldown] = useState(String(config.cooldownSeconds));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	const routeChoices = (STRATEGIES as readonly string[]).includes(route) ? [...STRATEGIES] : [route, ...STRATEGIES];

	const save = async () => {
		const trimmed = cooldown.trim();
		const seconds = Number(trimmed);
		if (trimmed === "" || !Number.isFinite(seconds) || seconds < 0) {
			setError("Cooldown must be a number of seconds, 0 or more.");
			return;
		}
		setBusy(true);
		setError(undefined);
		try {
			// Accounts and groups ride along unchanged: the config file is saved as a whole.
			const result = await client.saveGatewayConfig({
				route,
				cooldownSeconds: seconds,
				accounts: config.accounts.map(stripView),
				groups: config.groups,
			});
			onSaved(result);
		} catch (cause) {
			setError(messageOf(cause));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Card className="p-4">
			<div className="flex items-start gap-3">
				<span className="flex size-8 shrink-0 items-center justify-center rounded-control border border-line bg-surface-2 text-accent-fg">
					<Route className="size-4" aria-hidden />
				</span>
				<div className="min-w-0 flex-1">
					<h2 className="text-sm font-semibold tracking-tight text-fg">Strategy</h2>
					<p className="mt-0.5 text-xs leading-relaxed text-fg-muted">
						How the pool picks which account tries a request first, and how long a rate-limited or failing account is
						benched.
					</p>
				</div>
			</div>
			<div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
				<Field label="Route strategy" hint={STRATEGY_HINTS[route]}>
					<Select value={route} onChange={(event) => setRoute(event.target.value)} size="md">
						{routeChoices.map((value) => (
							<option key={value} value={value}>
								{value}
							</option>
						))}
					</Select>
				</Field>
				<Field label="Cooldown (seconds)" hint="How long a failing or rate-limited account sits out.">
					<Input type="number" min={0} step={1} value={cooldown} onChange={(event) => setCooldown(event.target.value)} size="md" />
				</Field>
			</div>
			{error === undefined ? null : (
				<ErrorNote className="mt-3" onRetry={() => void save()}>
					{error}
				</ErrorNote>
			)}
			<div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line/70 pt-3.5">
				<Button variant="primary" size="sm" icon={Save} loading={busy} onClick={() => void save()}>
					{busy ? "Saving…" : "Save routing"}
				</Button>
				<span className="text-[11px] text-fg-subtle">Saves the config file; a running gateway picks it up when it can reload.</span>
			</div>
		</Card>
	);
}

function poolDot(
	account: GatewayPoolAccountView,
	token: GatewayTokenView | undefined,
	quota: GatewayQuotaStateView | undefined,
): { className: string; title: string } {
	if (token?.lastError !== undefined) return { className: "bg-red-400", title: `key error: ${token.lastError}` };
	if (account.coolingUntil > Date.now()) return { className: "bg-amber-400", title: "cooling down after a rate limit or failure" };
	if (account.lastStatus !== undefined && account.lastStatus >= 400) {
		return { className: "bg-red-400", title: `last status ${account.lastStatus}` };
	}
	if (quota?.spent === true) return { className: "bg-amber-400", title: "quota spent for this window" };
	return { className: "bg-emerald-400", title: "ready" };
}

function QuotaCell({ quota }: { quota: GatewayQuotaStateView | undefined }) {
	if (quota === undefined) return <span className="text-fg-subtle">—</span>;
	const parts: string[] = [];
	if (quota.maxTokens !== undefined) parts.push(`${quota.tokens.toLocaleString()}/${quota.maxTokens.toLocaleString()} tok`);
	if (quota.maxRequests !== undefined) parts.push(`${quota.requests.toLocaleString()}/${quota.maxRequests.toLocaleString()} req`);
	return (
		<span className={quota.spent ? "text-amber-300" : undefined} title={quota.spent ? "Quota spent for this window" : undefined}>
			{parts.join(" · ")}
		</span>
	);
}

function TokenCell({ token }: { token: GatewayTokenView | undefined }) {
	if (token === undefined) return <span className="text-fg-subtle">—</span>;
	if (token.lastError !== undefined) {
		return (
			<span className="text-red-300" title={token.lastError}>
				error: {token.lastError}
			</span>
		);
	}
	if (token.signedIn === true) {
		return token.expiresAt === undefined ? (
			<span className="text-emerald-300">signed in</span>
		) : (
			<span title={`Token expires ${new Date(token.expiresAt).toLocaleString()}`}>
				signed in until {new Date(token.expiresAt).toLocaleTimeString()}
			</span>
		);
	}
	if (token.refreshes > 0) {
		const at = token.refreshedAt === undefined ? "" : ` · last ${new Date(token.refreshedAt).toLocaleTimeString()}`;
		return <span title={`Refreshed ${token.refreshes}×${at}`}>refreshed {token.refreshes}×</span>;
	}
	return <span className="text-fg-subtle">—</span>;
}

function PoolLegend() {
	return (
		<div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-subtle">
			<span className="flex items-center gap-1.5">
				<span className="size-2 rounded-full bg-emerald-400" aria-hidden /> Ready
			</span>
			<span className="flex items-center gap-1.5">
				<span className="size-2 rounded-full bg-amber-400" aria-hidden /> Cooling or quota spent
			</span>
			<span className="flex items-center gap-1.5">
				<span className="size-2 rounded-full bg-red-400" aria-hidden /> Key or upstream error
			</span>
		</div>
	);
}

function PoolPanel({ running }: { running: boolean }) {
	const pool = useLoad(
		(signal) => (running ? client.gatewayPool(signal) : Promise.resolve(undefined)),
		`pool:${running ? "on" : "off"}`,
	);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string }>();

	const refreshKeys = async () => {
		setBusy(true);
		setMessage(undefined);
		try {
			const result = await client.refreshPool();
			const failed = result.refreshed.filter((entry) => !entry.ok);
			if (failed.length > 0) {
				setMessage({
					tone: "error",
					text: `Could not refresh: ${failed.map((entry) => `${entry.id}: ${entry.error ?? "failed"}`).join("; ")}`,
				});
			} else {
				setMessage({
					tone: "ok",
					text:
						result.refreshed.length === 0
							? "No account in the pool can refresh a key."
							: `Refreshed ${result.refreshed.length} ${result.refreshed.length === 1 ? "key" : "keys"}.`,
				});
			}
		} catch (cause) {
			setMessage({ tone: "error", text: messageOf(cause) });
		} finally {
			setBusy(false);
			pool.reload();
		}
	};

	const data: GatewayPoolView | undefined = pool.data;

	return (
		<Card className="flex flex-col p-4">
			<div className="flex flex-wrap items-center gap-2">
				<span className="flex size-8 shrink-0 items-center justify-center rounded-control border border-line bg-surface-2 text-accent-fg">
					<Activity className="size-4" aria-hidden />
				</span>
				<div className="min-w-0 flex-1">
					<h2 className="text-sm font-semibold tracking-tight text-fg">Live pool</h2>
					{data === undefined ? (
						<p className="mt-0.5 text-xs text-fg-muted">Which account the gateway would try right now.</p>
					) : (
						<p className="mt-0.5 text-[11px] text-fg-muted">
							strategy <span className="font-mono text-fg">{data.strategy}</span> · cooldown{" "}
							<span className="font-mono text-fg">{data.cooldownMs / 1000}s</span>
						</p>
					)}
				</div>
				<IconButton
					label="Reload the pool"
					tooltip="Reload the pool"
					icon={RefreshCw}
					variant="secondary"
					onClick={() => pool.reload()}
					disabled={!running}
					loading={pool.loading}
				/>
				<Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => void refreshKeys()} disabled={busy || !running} loading={busy}>
					{busy ? "Refreshing…" : "Refresh keys"}
				</Button>
			</div>

			{message === undefined ? null : (
				<Banner
					tone={message.tone === "ok" ? "success" : "danger"}
					className="mt-3"
					onDismiss={() => setMessage(undefined)}
				>
					{message.text}
				</Banner>
			)}

			{!running ? (
				<EmptyState
					size="sm"
					icon={Gauge}
					title="Pool unavailable"
					description="The gateway is offline; the live pool is shown once it is running."
				/>
			) : pool.error !== undefined ? (
				<ErrorNote className="mt-3" onRetry={pool.reload}>
					{pool.error}
				</ErrorNote>
			) : data === undefined ? (
				pool.loading ? (
					<Loading label="Loading the pool…" />
				) : (
					<EmptyState size="sm" icon={Gauge} title="No pool" />
				)
			) : (
				<>
					<TableWrap className="mt-3" minWidth={780} maxHeight="26rem">
						<thead>
							<tr>
								<Th>Account</Th>
								<Th>Provider</Th>
								<Th align="right">Weight</Th>
								<Th align="right">In flight</Th>
								<Th align="right">Cooling</Th>
								<Th align="right">Last status</Th>
								<Th>Quota</Th>
								<Th>Key</Th>
							</tr>
						</thead>
						<tbody>
							{data.accounts.map((account) => {
								const quota = data.quotas.find((entry) => entry.accountId === account.id);
								const token = data.tokens.find((entry) => entry.id === account.id);
								const dot = poolDot(account, token, quota);
								return (
									<Tr key={account.id}>
										<Td>
											<span className="flex items-center gap-2">
												<span className={cn("size-2 shrink-0 rounded-full", dot.className)} title={dot.title} />
												<span className="font-mono text-[11px] text-fg">{account.id}</span>
											</span>
										</Td>
										<Td>{account.provider}</Td>
										<Td align="right" mono numeric className="text-fg">
											{account.weight}
										</Td>
										<Td align="right" mono numeric className="text-fg">
											{account.inFlight}
											{account.maxConcurrent === undefined ? "" : ` / ${account.maxConcurrent}`}
										</Td>
										<Td align="right" mono numeric className={account.coolingUntil > Date.now() ? "text-amber-300" : undefined}>
											{coolingText(account.coolingUntil)}
										</Td>
										<Td align="right" mono numeric>
											{account.lastStatus === undefined ? (
												<span className="text-fg-subtle">—</span>
											) : (
												<span className={account.lastStatus < 400 ? "text-emerald-300" : "text-red-300"}>
													{account.lastStatus}
												</span>
											)}
										</Td>
										<Td mono numeric>
											<QuotaCell quota={quota} />
										</Td>
										<Td mono className="max-w-56 truncate">
											<TokenCell token={token} />
										</Td>
									</Tr>
								);
							})}
						</tbody>
					</TableWrap>
					<PoolLegend />
				</>
			)}
		</Card>
	);
}

/* ────────────────────────────── Routing groups ────────────────────────────── */

/** The model ids an account serves, with the alias names a group target may also use. */
function servedModels(account: GatewayAccountView | undefined): string[] {
	if (account === undefined) return [];
	return [...account.models, ...Object.keys(account.aliases ?? {})];
}

interface GroupFormProps {
	original?: GatewayGroupView;
	accounts: GatewayAccountView[];
	busy: boolean;
	error?: string;
	onCancel: () => void;
	onSubmit: (group: GatewayGroupView) => void;
}

/** Add/edit dialog for one routing group: its name and its ordered account → model targets. */
function GroupForm({ original, accounts, busy, error, onCancel, onSubmit }: GroupFormProps) {
	const first = accounts[0];
	const [name, setName] = useState(original?.name ?? "");
	const [targets, setTargets] = useState<GatewayGroupTarget[]>(
		original === undefined
			? [{ account: first?.id ?? "", model: first?.models[0] ?? "" }]
			: original.targets.map((target) => ({ ...target })),
	);
	const [localError, setLocalError] = useState<string>();
	const message = error ?? localError;
	const formId = "gateway-group-form";

	const changeTarget = (index: number, patch: Partial<GatewayGroupTarget>) => {
		setTargets((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
	};

	const changeAccount = (index: number, accountId: string) => {
		const account = accounts.find((entry) => entry.id === accountId);
		setTargets((rows) =>
			rows.map((row, at) => {
				if (at !== index) return row;
				// Keep the model when the new account serves it; otherwise start from the account's first model.
				const keep = account !== undefined && servedModels(account).includes(row.model);
				return { account: accountId, model: keep ? row.model : (account?.models[0] ?? "") };
			}),
		);
	};

	const moveTarget = (index: number, by: -1 | 1) => {
		setTargets((rows) => {
			const to = index + by;
			if (to < 0 || to >= rows.length) return rows;
			const next = [...rows];
			const [row] = next.splice(index, 1);
			if (row !== undefined) next.splice(to, 0, row);
			return next;
		});
	};

	const addTarget = () => {
		setTargets((rows) => [...rows, { account: first?.id ?? "", model: first?.models[0] ?? "" }]);
	};

	const submit = () => {
		const trimmed = name.trim();
		if (trimmed === "") {
			setLocalError("The group needs a name.");
			return;
		}
		if (targets.length === 0) {
			setLocalError("Add at least one target to the group.");
			return;
		}
		for (const [index, target] of targets.entries()) {
			if (target.account.trim() === "") {
				setLocalError(`Target ${index + 1} needs an account.`);
				return;
			}
			if (target.model.trim() === "") {
				setLocalError(`Target ${index + 1} needs a model.`);
				return;
			}
		}
		setLocalError(undefined);
		onSubmit({
			name: trimmed,
			targets: targets.map((target) => ({ account: target.account.trim(), model: target.model.trim() })),
		});
	};

	return (
		<Modal
			open
			onClose={onCancel}
			busy={busy}
			size="lg"
			title={original === undefined ? "Add routing group" : `Edit group ${original.name}`}
			description={
				original === undefined
					? "Clients ask for the group as group/<name>. Targets are tried in order; the next takes over when one is rate limited, fails or is unreachable."
					: "Changes are written to .anvil/gateway.json. Reorder targets to change which account is tried first."
			}
			footer={
				<>
					{message === undefined ? null : (
						<p
							role="alert"
							className="mr-auto min-w-0 flex-1 basis-56 text-xs leading-relaxed break-words whitespace-pre-wrap text-red-300"
						>
							{message}
						</p>
					)}
					<Button variant="secondary" size="md" onClick={onCancel} disabled={busy}>
						Cancel
					</Button>
					<Button type="submit" form={formId} variant="primary" size="md" icon={Save} loading={busy}>
						{busy ? "Saving…" : "Save group"}
					</Button>
				</>
			}
		>
			<form
				id={formId}
				className="flex flex-col gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					submit();
				}}
			>
				<FormSection title="Group" hint="Letters, digits, dots, underscores and dashes; starts with a letter or digit.">
					<Field label="Group name" hint="Clients ask for it as group/<name>." className="sm:col-span-2">
						<Input
							value={name}
							onChange={(event) => setName(event.target.value)}
							placeholder="fast"
							size="md"
							className="font-mono"
						/>
					</Field>
				</FormSection>

				<FormSection title="Targets" hint="Tried from top to bottom; a retryable failure moves on to the next target.">
					<div className="flex flex-col gap-2 sm:col-span-2">
						{targets.length === 0 ? (
							<p className="rounded-control border border-dashed border-line px-3 py-2 text-[11px] text-fg-subtle">
								No targets yet — add the first account and model to try.
							</p>
						) : null}
						{targets.map((target, index) => {
							const account = accounts.find((entry) => entry.id === target.account);
							const known = account !== undefined;
							const choices = servedModels(account);
							const listId = `gateway-group-models-${index}`;
							return (
								<div
									key={index}
									className="flex flex-col gap-2 rounded-control border border-line/80 bg-surface-0/40 p-2.5 sm:flex-row sm:items-center"
								>
									<span className="w-5 shrink-0 text-center font-mono text-[11px] text-fg-subtle" aria-hidden>
										{index + 1}
									</span>
									<Select
										value={target.account}
										onChange={(event) => changeAccount(index, event.target.value)}
										aria-label={`Account for target ${index + 1}`}
										size="md"
										wrapperClassName="min-w-0 flex-1"
										className="font-mono"
									>
										{target.account === "" ? <option value="">Select an account</option> : null}
										{!known && target.account !== "" ? (
											<option value={target.account}>{target.account} (not configured)</option>
										) : null}
										{accounts.map((entry) => (
											<option key={entry.id} value={entry.id}>
												{entry.id}
											</option>
										))}
									</Select>
									<Input
										value={target.model}
										onChange={(event) => changeTarget(index, { model: event.target.value })}
										list={listId}
										placeholder="model id"
										aria-label={`Model for target ${index + 1}`}
										size="md"
										className="min-w-0 flex-1 font-mono"
									/>
									<datalist id={listId}>
										{choices.map((choice) => (
											<option key={choice} value={choice} />
										))}
									</datalist>
									<div className="flex shrink-0 items-center gap-0.5 self-end sm:self-auto">
										<IconButton
											label={`Move target ${index + 1} up`}
											tooltip="Move up"
											icon={ChevronUp}
											onClick={() => moveTarget(index, -1)}
											disabled={busy || index === 0}
										/>
										<IconButton
											label={`Move target ${index + 1} down`}
											tooltip="Move down"
											icon={ChevronDown}
											onClick={() => moveTarget(index, 1)}
											disabled={busy || index === targets.length - 1}
										/>
										<IconButton
											label={`Remove target ${index + 1}`}
											tooltip="Remove target"
											icon={Trash}
											variant="danger-ghost"
											onClick={() => setTargets((rows) => rows.filter((_, at) => at !== index))}
											disabled={busy}
										/>
									</div>
								</div>
							);
						})}
						<div className="flex flex-wrap items-center gap-2">
							<Button variant="secondary" size="sm" icon={Plus} onClick={addTarget} disabled={busy || accounts.length === 0}>
								Add target
							</Button>
							{accounts.length === 0 ? (
								<span className="text-[11px] text-fg-subtle">Add an account on the Accounts tab before adding targets.</span>
							) : (
								<span className="text-[11px] text-fg-subtle">A target may name an alias the account defines.</span>
							)}
						</div>
					</div>
				</FormSection>
			</form>
		</Modal>
	);
}

type GroupEditing = { mode: "add" } | { mode: "edit"; group: GatewayGroupView };

/** The routing groups list: each group's ordered chain, with add, edit and delete saved through the config file. */
function GroupsSection({ config, onSaved }: { config: GatewayConfigView; onSaved: (result: GatewayConfigSaveResult) => void }) {
	const [editing, setEditing] = useState<GroupEditing>();
	const [deleting, setDeleting] = useState<GatewayGroupView>();
	const [busy, setBusy] = useState(false);
	const [formError, setFormError] = useState<string>();
	const [deleteError, setDeleteError] = useState<string>();
	const groups = config.groups;
	const accounts = config.accounts;

	const save = async (nextGroups: GatewayGroupView[], after: () => void, onError: (message: string) => void) => {
		setBusy(true);
		try {
			const result = await client.saveGatewayConfig({
				route: config.route,
				cooldownSeconds: config.cooldownSeconds,
				accounts: accounts.map(stripView),
				groups: nextGroups,
			});
			after();
			onSaved(result);
		} catch (cause) {
			onError(messageOf(cause));
		} finally {
			setBusy(false);
		}
	};

	const submitGroup = (group: GatewayGroupView) => {
		setFormError(undefined);
		const at = editing?.mode === "edit" ? groups.findIndex((entry) => entry.name === editing.group.name) : -1;
		const next = at === -1 ? [...groups, group] : groups.map((entry, index) => (index === at ? group : entry));
		void save(
			next,
			() => setEditing(undefined),
			(message) => setFormError(message),
		);
	};

	const confirmRemove = () => {
		if (deleting === undefined) return;
		setDeleteError(undefined);
		const name = deleting.name;
		const next = groups.filter((entry) => entry.name !== name);
		void save(
			next,
			() => {
				if (editing?.mode === "edit" && editing.group.name === name) setEditing(undefined);
				setDeleting(undefined);
			},
			(message) => {
				setDeleting(undefined);
				setDeleteError(message);
			},
		);
	};

	const openAdd = () => {
		setFormError(undefined);
		setDeleteError(undefined);
		setEditing({ mode: "add" });
	};

	return (
		<Card className="flex flex-col">
			<div className="flex flex-wrap items-start justify-between gap-3 p-4">
				<div className="flex min-w-0 items-start gap-3">
					<span className="flex size-8 shrink-0 items-center justify-center rounded-control border border-line bg-surface-2 text-accent-fg">
						<Layers className="size-4" aria-hidden />
					</span>
					<div className="min-w-0 flex-1">
						<h2 className="text-sm font-semibold tracking-tight text-fg">Routing groups</h2>
						<p className="mt-0.5 text-xs leading-relaxed text-fg-muted">
							An ordered failover chain across accounts, providers and models. Clients ask for a group as{" "}
							<span className="font-mono text-fg-subtle">group/&lt;name&gt;</span>; targets are tried in order until one
							answers, and usage is recorded under the account and model that did.
						</p>
					</div>
				</div>
				<Button
					variant="primary"
					size="sm"
					icon={Plus}
					onClick={openAdd}
					disabled={busy || editing?.mode === "add" || accounts.length === 0}
					title={accounts.length === 0 ? "Add an account first" : "Add a routing group"}
				>
					Add group
				</Button>
			</div>

			{deleteError === undefined ? null : (
				<div className="px-4 pb-3">
					<Banner tone="danger" onDismiss={() => setDeleteError(undefined)}>
						{deleteError}
					</Banner>
				</div>
			)}

			{groups.length === 0 ? (
				<EmptyState
					size="sm"
					icon={Layers}
					title="No routing groups"
					description="Add a group to give one model name a failover chain across accounts, providers and models."
					action={
						<Button variant="primary" size="sm" icon={Plus} onClick={openAdd} disabled={busy || accounts.length === 0}>
							Add group
						</Button>
					}
				/>
			) : (
				<ul className="border-t border-line/70">
					{groups.map((group) => (
						<li
							key={group.name}
							className="flex flex-col gap-2 border-b border-line/70 px-4 py-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-3"
						>
							<div className="min-w-0 sm:w-44 sm:shrink-0">
								<p className="truncate font-mono text-xs font-medium text-fg" title={`group/${group.name}`}>
									group/{group.name}
								</p>
								<p className="mt-0.5 text-[11px] text-fg-subtle">
									{group.targets.length} {group.targets.length === 1 ? "target" : "targets"}
								</p>
							</div>
							<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
								{group.targets.map((target, index) => (
									<span
										key={`${target.account}\u0000${target.model}\u0000${index}`}
										className="inline-flex min-w-0 items-center gap-1.5"
									>
										{index === 0 ? null : (
											<span className="text-[11px] text-fg-subtle" aria-hidden>
												→
											</span>
										)}
										<Chip className="text-fg" title={`${target.account} → ${target.model}`}>
											{target.account} → {target.model}
										</Chip>
									</span>
								))}
							</div>
							<div className="flex shrink-0 items-center gap-0.5 self-end sm:self-auto">
								<Button
									variant="secondary"
									size="sm"
									icon={Pencil}
									onClick={() => {
										setFormError(undefined);
										setDeleteError(undefined);
										setEditing({ mode: "edit", group });
									}}
									disabled={busy}
									title={`Edit group ${group.name}`}
									aria-label={`Edit group ${group.name}`}
								>
									<span className="hidden sm:inline">Edit</span>
								</Button>
								<Button
									variant="danger-ghost"
									size="sm"
									icon={Trash}
									onClick={() => {
										setDeleteError(undefined);
										setDeleting(group);
									}}
									disabled={busy}
									title={`Delete group ${group.name}`}
									aria-label={`Delete group ${group.name}`}
								>
									<span className="hidden sm:inline">Delete</span>
								</Button>
							</div>
						</li>
					))}
				</ul>
			)}

			{editing === undefined ? null : (
				<GroupForm
					key={editing.mode === "edit" ? `edit:${editing.group.name}` : "add"}
					original={editing.mode === "edit" ? editing.group : undefined}
					accounts={accounts}
					busy={busy}
					error={formError}
					onCancel={() => {
						if (busy) return;
						setEditing(undefined);
						setFormError(undefined);
					}}
					onSubmit={submitGroup}
				/>
			)}

			<ConfirmDialog
				open={deleting !== undefined}
				title={`Delete group “${deleting?.name ?? ""}”?`}
				description="This removes the group from .anvil/gateway.json and saves the config. A running gateway reloads when it can; otherwise restart it to apply."
				confirmLabel="Delete group"
				cancelLabel="Keep group"
				tone="danger"
				busy={busy}
				onConfirm={confirmRemove}
				onCancel={() => {
					if (!busy) setDeleting(undefined);
				}}
			/>
		</Card>
	);
}

function RoutingTab({
	config,
	error,
	loading,
	running,
	reload,
	onSaved,
}: {
	config?: GatewayConfigView;
	error?: string;
	loading: boolean;
	running: boolean;
	reload: () => void;
	onSaved: (result: GatewayConfigSaveResult) => void;
}) {
	if (error !== undefined) return <ErrorNote onRetry={reload}>{error}</ErrorNote>;
	if (config === undefined) {
		return loading ? <Loading label="Loading routing…" /> : <EmptyState icon={Route} title="No gateway config" />;
	}
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<RoutingForm config={config} onSaved={onSaved} />
			<GroupsSection config={config} onSaved={onSaved} />
			<PoolPanel running={running} />
		</div>
	);
}

/* ────────────────────────────── Usage ────────────────────────────── */

/** Token share per account, as a stacked bar with a legend (the shape Usage pages of mature tools share). */
function ShareBar({ entries }: { entries: GatewayUsageEntry[] }) {
	const byAccount = new Map<string, number>();
	for (const entry of entries) byAccount.set(entry.accountId, (byAccount.get(entry.accountId) ?? 0) + entry.totalTokens);
	const segments = [...byAccount.entries()].filter(([, tokens]) => tokens > 0).sort((left, right) => right[1] - left[1]);
	const total = segments.reduce((sum, [, tokens]) => sum + tokens, 0);
	if (total <= 0) return null;
	return (
		<Card className="p-4">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3 className="text-sm font-medium text-fg">Token share by account</h3>
				<span className="font-mono text-[11px] text-fg-subtle tabular-nums">{total.toLocaleString()} tokens</span>
			</div>
			<div className="mt-3 flex h-2.5 gap-0.5" role="img" aria-label="Token share by account">
				{segments.map(([account, tokens], index) => (
					<div
						key={account}
						className="h-full min-w-1 rounded-xs first:rounded-l-full last:rounded-r-full"
						style={{ flex: `${(tokens / total) * 100} 1 0`, backgroundColor: SHARE_COLORS[index % SHARE_COLORS.length] }}
					/>
				))}
			</div>
			<ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[11px]">
				{segments.map(([account, tokens], index) => (
					<li key={account} className="flex items-center gap-1.5">
						<span
							aria-hidden
							className="size-2 shrink-0 rounded-xs"
							style={{ backgroundColor: SHARE_COLORS[index % SHARE_COLORS.length] }}
						/>
						<span className="font-mono text-fg-muted">{account}</span>
						<span className="font-mono text-fg tabular-nums">{tokens.toLocaleString()}</span>
						<span className="text-fg-subtle tabular-nums">{((tokens / total) * 100).toFixed(1)}%</span>
					</li>
				))}
			</ul>
		</Card>
	);
}

function UsageTab({ running, hasGateway }: { running: boolean; hasGateway: boolean }) {
	const usage = useLoad(
		(signal) => (running ? client.gatewayUsage(signal) : Promise.resolve(undefined)),
		`usage:${running ? "on" : "off"}`,
	);
	const data: GatewayUsageView | undefined = usage.data;

	let body: ReactNode;
	if (!running) {
		body = (
			<Card>
				<EmptyState
					icon={ChartColumn}
					title="Usage unavailable"
					description={
						hasGateway
							? "The gateway is offline. Usage is counted by the running gateway and shown here once it starts."
							: "This UI was started without a gateway, so there is no usage to show."
					}
				/>
			</Card>
		);
	} else if (usage.error !== undefined) {
		body = (
			<ErrorNote onRetry={usage.reload}>{usage.error}</ErrorNote>
		);
	} else if (data === undefined) {
		body = usage.loading ? <Loading label="Loading usage…" /> : <EmptyState icon={ChartColumn} title="No usage" />;
	} else {
		const totals = data.totals;
		const cacheTokens = totals.cacheReadTokens + totals.cacheWriteTokens;
		const entries = [...data.entries].sort((left, right) => right.totalTokens - left.totalTokens || right.attempts - left.attempts);
		const peak = entries.reduce((max, entry) => Math.max(max, entry.totalTokens), 0);
		body = (
			<div className="flex min-w-0 flex-col gap-4">
				<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
					<StatTile
						label="Attempts"
						value={totals.attempts.toLocaleString()}
						title="Upstream attempts, whether or not they produced a response"
						icon={Activity}
					/>
					<StatTile
						label="Requests"
						value={totals.requests.toLocaleString()}
						title="Attempts whose response was forwarded to the client"
						icon={CircleCheck}
					/>
					<StatTile
						label="Failures"
						value={totals.failures.toLocaleString()}
						title="Attempts that failed"
						icon={TriangleAlert}
						tone={totals.failures > 0 ? "danger" : "default"}
					/>
					<StatTile label="Input tokens" value={totals.inputTokens.toLocaleString()} />
					<StatTile label="Output tokens" value={totals.outputTokens.toLocaleString()} />
					<StatTile
						label="Cache tokens"
						value={cacheTokens.toLocaleString()}
						hint={`read ${totals.cacheReadTokens.toLocaleString()} · write ${totals.cacheWriteTokens.toLocaleString()}`}
					/>
					<StatTile label="Total tokens" value={totals.totalTokens.toLocaleString()} tone="accent" />
				</div>

				{entries.length === 0 ? (
					<Card>
						<EmptyState
							size="sm"
							icon={ChartColumn}
							title="No requests recorded yet"
							description="Send one through the gateway and it shows up here."
						/>
					</Card>
				) : (
					<>
						<ShareBar entries={entries} />
						<TableWrap minWidth={680} maxHeight="30rem">
							<thead>
								<tr>
									<Th>Account</Th>
									<Th>Model</Th>
									<Th align="right">Attempts</Th>
									<Th align="right">Requests</Th>
									<Th align="right">Tokens</Th>
									<Th align="right">Failures</Th>
								</tr>
							</thead>
							<tbody>
								{entries.map((entry) => (
									<Tr key={`${entry.accountId}\u0000${entry.model}`}>
										<Td mono className="text-fg">
											{entry.accountId}
										</Td>
										<Td mono>{entry.model}</Td>
										<Td align="right" mono numeric>
											{entry.attempts}
										</Td>
										<Td align="right" mono numeric>
											{entry.requests}
										</Td>
										<Td align="right" mono numeric className="text-fg">
											<span className="flex items-center justify-end gap-2">
												<span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-surface-3 sm:block" aria-hidden>
													<span
														className="block h-full rounded-full bg-accent/80"
														style={{ width: `${peak > 0 ? Math.max(2, (entry.totalTokens / peak) * 100) : 0}%` }}
													/>
												</span>
												{entry.totalTokens.toLocaleString()}
											</span>
										</Td>
										<Td align="right" mono numeric className={entry.failures > 0 ? "text-red-300" : undefined}>
											{entry.failures}
										</Td>
									</Tr>
								))}
							</tbody>
						</TableWrap>
					</>
				)}
			</div>
		);
	}

	return (
		<section className="flex min-w-0 flex-col gap-4">
			<div className="flex flex-wrap items-start gap-2">
				<div className="min-w-0 flex-1">
					<h2 className="text-sm font-semibold tracking-tight text-fg">Usage</h2>
					<p className="mt-0.5 text-xs leading-relaxed text-fg-muted">
						What the gateway has spent since it started, per account and model.
						{data === undefined ? null : (
							<>
								{" "}
								Since <span className="font-mono text-fg-subtle">{new Date(data.since).toLocaleString()}</span>.
							</>
						)}
					</p>
				</div>
				<IconButton
					label="Reload usage"
					tooltip="Reload usage"
					icon={RefreshCw}
					variant="secondary"
					onClick={() => usage.reload()}
					disabled={!running}
					loading={usage.loading}
				/>
			</div>
			{body}
		</section>
	);
}
