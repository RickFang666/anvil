/**
 * What the control API of `anvil ui` sends and takes, as a client reads it.
 */

/** How a run ended, or that it has not. */
export type RunStatus = "running" | "done" | "error" | "cancelled";

/** What the server is: the workspace it runs in, what a run starts with, and the sessions it keeps. */
export interface ServerState {
	cwd: string;
	model: string;
	permissionMode: string;
	permissionModes: string[];
	sessions: SessionSummary[];
	/** The project the workspace belongs to, when the server keeps a project registry. */
	project?: ProjectView;
	/** True when the UI runs in demo mode with a built-in mock model. */
	demo?: boolean;
}

/** One project the UI knows: a directory with a name, when it was last opened, and whether it is active. */
export interface ProjectView {
	id: string;
	name: string;
	path: string;
	lastOpenedAt: number;
	isCurrent: boolean;
}

/** What `GET /api/projects` answers: the active project and every project the UI remembers. */
export interface ProjectsView {
	current: ProjectView;
	projects: ProjectView[];
}

/** What `POST /api/projects/create` takes: a new folder under an existing parent, initialized as a git repo unless `git` is false. */
export interface CreateProjectInput {
	parent: string;
	name: string;
	git?: boolean;
}

/** What `POST /api/projects/create` answers: the new active project and whether git was initialized. */
export interface ProjectCreated {
	project: ProjectView;
	projects: ProjectView[];
	gitInitialized?: boolean;
}

/** Where a locally discovered provider came from. */
export type ProviderSource = "cc-switch" | "claude-code" | "codex" | "gemini" | "opencode" | "env";

/**
 * One provider discovery found on this machine, as onboarding shows it. `hasKey` says a key exists;
 * the key and the name of its variable are never sent.
 */
export interface DiscoveredProviderView {
	id: string;
	label: string;
	source: ProviderSource;
	protocol: string;
	baseUrl: string;
	models: string[];
	defaultModel?: string;
	isCurrent?: boolean;
	hasKey: boolean;
}

/** One outside agent Anvil knows, and whether its command is installed and the project configured it. */
export interface AgentChoiceView {
	name: string;
	title: string;
	installed: boolean;
	configured: boolean;
}

/** What `GET /api/onboarding` answers: what is configured, what was found, and what still needs setup. */
export interface OnboardingView {
	needsSetup: boolean;
	gateway: { url?: string; running: boolean; auto: boolean };
	providers: DiscoveredProviderView[];
	agents: AgentChoiceView[];
	project: ProjectView;
}

/** What `POST /api/onboarding/apply` takes: the providers to pool, agents to add, and the model to use. */
export interface ApplyOnboardingInput {
	/** Provider ids to write as accounts. May be empty when `agents` names at least one agent. */
	providerIds: string[];
	agents?: string[];
	model?: string;
	/**
	 * Whether every selected provider is pooled behind the gateway. `false` writes only the first
	 * selected provider as an account; omitted, the server pools all of them.
	 */
	pool?: boolean;
}

/** What `POST /api/onboarding/apply` answers: the onboarding view after the change, and the model chosen. */
export interface ApplyOnboardingResult {
	ok: true;
	onboarding: OnboardingView;
	model: string;
}

/** One run the server keeps: what it was asked, how it stands and which frames it still holds. */
export interface RunSummary {
	id: string;
	prompt: string;
	status: RunStatus;
	startedAt: number;
	endedAt?: number;
	sessionId?: string;
	model?: string;
	permissionMode?: string;
	error?: string;
	/** The oldest sequence still buffered, and the newest one the run produced. */
	firstSeq: number;
	lastSeq: number;
	/** The newest sequence the buffer dropped, or 0 when it dropped none. */
	droppedThrough: number;
}

/** The answer to a run that was started: the id to follow it by. */
export interface RunStarted {
	runId: string;
}

/** An image a run is given: base64 bytes and the type they are. */
export interface ImageInput {
	type: "image";
	data: string;
	mimeType: string;
}

/** What a run is started with. Only the prompt is required. */
export interface StartRun {
	prompt: string;
	/** Title of the thread a new session starts with, when the person named it. */
	title?: string;
	resume?: string;
	fork?: string;
	forkEntry?: string;
	model?: string;
	/**
	 * Name of an outside agent configured in the workspace's `.anvil/config.json` under `agents`.
	 * When set, the run drives that agent over ACP instead of Anvil's own agent; `resume`, `fork`
	 * and `model` do not apply to it.
	 */
	agent?: string;
	permissionMode?: string;
	images?: ImageInput[];
	/**
	 * Starts the run in a new git worktree on its own `anvil/...` branch, so the session's cwd is the
	 * worktree. Only Anvil's own agent (no `agent`) works in a worktree.
	 */
	worktree?: boolean;
}

/** One outside agent a workspace configured, as `GET /api/agents` lists it. */
export interface OutsideAgentChoice {
	name: string;
	description?: string;
	/** Human-readable name of the agent, when the server lists the presets it knows. */
	title?: string;
	/** True when the project's `.anvil/config.json` configures this agent. */
	configured?: boolean;
	/** True when the agent is installed and can be started. */
	installed?: boolean;
	/** True when the preset's ACP command is on PATH; sent beside `installed` by newer servers. */
	adapterInstalled?: boolean;
	/** True when the agent's own CLI is installed. */
	cliInstalled?: boolean;
	/** How to install the agent, in the agent's own words. */
	install?: string;
	/** The same install as a command to run. */
	installCommand?: { command: string; args: string[] };
	/** How to sign in to the agent, in the agent's own words. */
	signIn?: string;
	/** The same sign-in as a command to run. */
	signInCommand?: { command: string; args: string[] };
	/** Where the agent's documentation lives. */
	docs?: string;
}

/** What an item of the Needs you inbox is: a pending approval or question, or a run that just ended. */
export type NeedsYouKind = "approval" | "ask" | "finished" | "failed";

/** One item of `GET /api/needs-you`: who waits for the person, and what for. */
export interface NeedsYouItem {
	id: string;
	kind: NeedsYouKind;
	runId: string;
	sessionId?: string;
	project?: string;
	title?: string;
	tool?: string;
	effect?: string;
	question?: string;
	choices?: string[];
	at: number;
}

/** What `GET /api/needs-you` answers: everything waiting for the person, plus recently ended runs. */
export interface NeedsYouView {
	items: NeedsYouItem[];
}

/** A tool call the run asks to have approved. */
export interface Approval {
	id: string;
	tool: string;
	effect?: string;
	mode?: string;
	params?: unknown;
}

/** A question the run asks the person at the client. */
export interface Ask {
	id: string;
	question: string;
	choices?: string[];
}

/** How far an answer to an approval reaches: this one call, or every later call of the same session. */
export type ApprovalScope = "once" | "session";

/** What an answer to an approval may carry beyond the decision itself. */
export interface ApprovalAnswer {
	scope?: ApprovalScope;
	comment?: string;
}

/** How an approval was settled, and by whom: the person, or a session that already allowed the call. */
export interface ApprovalResolution {
	id: string;
	decision: "allow" | "deny";
	scope: ApprovalScope;
	comment?: string;
	auto?: boolean;
}

/** What a message sent while a run works does: turn the run, or wait for the turn it is in to end. */
export type MessageMode = "steer" | "followUp";

/** A message a client sent while a run was at work, as the frames of the run tell it back. */
export interface QueuedMessage {
	id: string;
	text: string;
	mode: MessageMode;
}

/** What the server answered a queued message with. */
export interface QueuedMessageAck {
	id: string;
	mode: MessageMode;
}

/** The frames a run no longer holds, as it tells a client that asked for them. */
export interface FrameGap {
	from: number;
	to: number;
}

/** One node of a session's tree, as the transcript route sends it. */
export interface TranscriptEntry {
	id: string;
	parentId: string | null;
	kind: "meta" | "message" | "summary";
	payload: unknown;
	timestamp: number;
}

/** The branch of a session a client asked for: every entry from the root to the one it named, or to the leaf. */
export interface SessionTranscript {
	id: string;
	file: string;
	title?: string;
	cwd: string;
	model: unknown;
	leafId: string | null;
	entries: TranscriptEntry[];
}

/** One model a run may name. */
export interface ModelChoice {
	id: string;
	provider: string;
	ownedBy: string;
}

/** The models a run may name: what the gateway serves, or the one the server was started with. */
export interface ModelList {
	default: string;
	source: "gateway" | "configured";
	models: ModelChoice[];
}

/** A session on disk, as the list of them shows it. */
export interface SessionSummary {
	id: string;
	file: string;
	title?: string;
	cwd: string;
	model?: unknown;
	entries: number;
	messages: number;
	updatedAt: number;
}

/** What renaming a session answers: the session as the list now shows it. */
export interface SessionRenamed {
	session: SessionSummary;
}

/** One entry of a session that a search found. */
export interface SessionMatch {
	sessionId: string;
	file: string;
	title?: string;
	entryId: string;
	role: string;
	timestamp: number;
	snippet: string;
}

/** An item of the todo list a session holds. */
export interface TodoItem {
	content: string;
	status: string;
}

/** What a transcript spent. */
export interface TranscriptUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
	cost: number;
}

/** One delegation a session handed out and got back. */
export interface DelegationRecord {
	toolCallId: string;
	/** The task as the model wrote it. */
	task?: string;
	/** The worktree the sub-agent worked in. */
	name?: string;
	path?: string;
	branch?: string;
	/** The outside agent that did the work; absent when Anvil's own kernel did it. */
	agent?: string;
	stopReason?: string;
	sessionId?: string;
	failed?: boolean;
	durationMs?: number;
	tokens?: number;
	cost?: number;
	[key: string]: unknown;
}

/** One delegation still at work. */
export interface PendingDelegation {
	toolCallId: string;
	task?: string;
	agent?: string;
	[key: string]: unknown;
}

/** The delegations of a session: the ones that came back and the ones still at work. */
export interface Delegations {
	records: DelegationRecord[];
	pending: PendingDelegation[];
}

/** A file a tool changed, as it was before the change. */
export interface Checkpoint {
	id: string;
	tool: string;
	path: string;
	createdAt: number;
	existed: boolean;
}

/** What a session changed in one file, from before its first checkpoint to now. */
export interface CheckpointDiff {
	path: string;
	tool: string;
	patch: string;
	added: number;
	removed: number;
	created: boolean;
	deleted: boolean;
}

/** The checkpoint an undo put back. */
export interface Undone {
	undone: Checkpoint;
}

/** An entry of a directory of the workspace. */
export interface DirEntry {
	name: string;
	kind: "dir" | "file" | "other";
	size?: number;
	mtime?: number;
}

/** One directory of the workspace. */
export interface DirListing {
	path: string;
	entries: DirEntry[];
	truncated: boolean;
}

/** One text file of the workspace. */
export interface FileText {
	path: string;
	text: string;
	size: number;
	mtime: number;
}

/** A job as the workspace recorded it. */
export interface JobRecord {
	id: string;
	prompt: string;
	cwd: string;
	pid: number;
	startedAt: string;
	endedAt?: string;
	status: string;
	exitCode?: number;
	sessionId?: string;
	sessionFile?: string;
	error?: string;
}

/**
 * A job the workspace left running, or that ended: whether its process is still there, and where
 * its output went.
 */
export interface JobView extends JobRecord {
	alive: boolean;
	log: string;
}

/** The tail of a job's output. */
export interface JobLog {
	log: string;
	truncated: boolean;
}

/** One entry of a project's schedule, with whether it runs and when it runs next. */
export interface ScheduleEntry {
	id: string;
	enabled: boolean;
	nextRunAt: string;
	/** What the scheduled turn is asked to do. */
	prompt?: string;
	/** How often it runs: `30s`, `15m`, `2h` or `1d`. */
	every?: string;
	/** The model the scheduled turn runs on; the project's own when absent. */
	model?: string;
	/** The permission mode of the scheduled turn; the project's own when absent. */
	permission?: string;
	[key: string]: unknown;
}

/** What `POST /api/schedule` takes: one entry to add to `.anvil/schedule.json`. */
export interface ScheduleInput {
	id: string;
	prompt: string;
	every: string;
	model?: string;
	permission?: string;
	enabled?: boolean;
}

/** A project's schedule. */
export interface Schedule {
	entries: ScheduleEntry[];
}

/** One file a repository reports as changed, as `GET /api/git/status` lists it. */
export interface GitChangedFile {
	path: string;
	status: string;
	added?: number;
	removed?: number;
}

/** What `GET /api/git/status` answers for the workspace, or for the session named. */
export interface GitStatus {
	/** False when the folder is not inside a git repository; the other fields are then absent. */
	repo: boolean;
	root?: string;
	branch?: string;
	/** True when the session works in its own git worktree rather than the main checkout. */
	worktree?: boolean;
	clean?: boolean;
	changed?: GitChangedFile[];
}

/** One uncommitted file with its unified patch, as `GET /api/git/diff` answers it. */
export interface GitDiffFile {
	path: string;
	status: string;
	added: number;
	removed: number;
	patch: string;
	created: boolean;
	deleted: boolean;
}

/** What `GET /api/git/diff` answers: every uncommitted change with its patch, or that there is no repo. */
export interface GitDiffResult {
	repo: boolean;
	files: GitDiffFile[];
}

/** What `POST /api/git/commit` answers: the commit it made. */
export interface GitCommitResult {
	ok: true;
	committed: boolean;
	/** Full hash of the commit. */
	commit: string;
	branch?: string;
}

/** What `POST /api/git/push` answers: whether the branch reached origin, and why not. */
export interface GitPushResult {
	ok: boolean;
	pushed: boolean;
	branch?: string;
	error?: string;
}

/** What `POST /api/git/pr` takes: the pull request title and body, for the session named. */
export interface GitPrInput {
	title?: string;
	body?: string;
	/** Branch the pull request merges into; omitted, the repository's main checkout branch. */
	base?: string;
	/** Open the pull request as a draft. */
	draft?: boolean;
	session?: string;
}

/** What `POST /api/git/commit-message` answers: a commit subject drafted from the uncommitted changes. */
export interface CommitMessageSuggestion {
	message: string;
}

/** What `POST /api/git/pr` answers: a pull request `gh` opened, or the command to run by hand. */
export interface GitPrResult {
	ok: true;
	via: "gh" | "manual";
	url?: string;
	command?: string;
	reason?: string;
}

/** What `POST /api/terminal/run` takes: one command, run in the session's directory when named. */
export interface TerminalRunInput {
	command: string;
	session?: string;
	timeoutMs?: number;
}

/** What `POST /api/terminal/run` answers: what the command printed and how it ended. */
export interface TerminalRunResult {
	ok: boolean;
	exitCode: number | null;
	output: string;
	durationMs: number;
	cwd: string;
	timedOut?: boolean;
}

/** The `{ ok: true }` a request that changes nothing answers with. */
export interface Ack {
	ok?: boolean;
}

/** What an account may spend in one window, as the config view names the window. */
export interface GatewayQuotaView {
	window?: string;
	windowSeconds?: number;
	maxTokens?: number;
	maxRequests?: number;
}

/**
 * One upstream account as the gateway console shows it: what it serves and how it is
 * authenticated, never a key. `hasKey` and `hasInlineKey` say whether a key exists, not what it is.
 */
export interface GatewayAccountView {
	id: string;
	provider: string;
	protocol: string;
	baseUrl: string;
	models: string[];
	aliases?: Record<string, string>;
	apiKeyEnv?: string;
	/** Whether `apiKeyEnv` names a variable that is set in the environment the server runs in. */
	hasKey: boolean;
	/** Whether the file carries an inline `apiKey`; the value itself is never sent. */
	hasInlineKey: boolean;
	auth?: "x-api-key" | "bearer" | "x-goog-api-key";
	headers?: Record<string, string>;
	weight?: number;
	maxConcurrent?: number;
	quota?: GatewayQuotaView;
	tokenCommand?: { command: string; args: string[] };
	login?: { deviceUrl: string; tokenUrl: string; clientId: string; scope?: string };
}

/** What a provider needs to start an account: where it answers, in which protocol, and the key variable it reads. */
export interface ProviderPresetView {
	id: string;
	protocol: string;
	baseUrl: string;
	apiKeyEnv: string;
	auth?: string;
	headers?: Record<string, string>;
}

/** One step of a routing group's failover chain: an account and the model it sends upstream. */
export interface GatewayGroupTarget {
	account: string;
	model: string;
}

/** A routing group as the console shows it: a name clients ask for as `group/<name>` and its ordered targets. */
export interface GatewayGroupView {
	name: string;
	targets: GatewayGroupTarget[];
}

/** The gateway config file as `GET /api/gateway/config` shows it. */
export interface GatewayConfigView {
	/** Absolute path of `.anvil/gateway.json`. */
	file: string;
	exists: boolean;
	gatewayUrl?: string;
	running: boolean;
	route: string;
	cooldownSeconds: number;
	accounts: GatewayAccountView[];
	/** Ordered failover chains a client asks for as `group/<name>`. */
	groups: GatewayGroupView[];
	presets: ProviderPresetView[];
}

/**
 * One account as a save sends it: the view's fields plus an inline key when one is being set.
 * `hasKey` and `hasInlineKey` are ignored on save, and an empty or missing `apiKey` keeps the
 * environment key or the inline key the file already had.
 */
export interface GatewayAccountInput extends Omit<GatewayAccountView, "hasKey" | "hasInlineKey"> {
	hasKey?: boolean;
	hasInlineKey?: boolean;
	apiKey?: string;
}

/**
 * What `PUT /api/gateway/config` takes. Omitted `route`, `cooldownSeconds` and `groups` keep the
 * file's values; an empty `groups` array removes every group.
 */
export interface GatewayConfigInput {
	route?: string;
	cooldownSeconds?: number;
	accounts: GatewayAccountInput[];
	groups?: GatewayGroupView[];
}

/** What a save answers: the config as it now stands, and whether the running gateway picked it up. */
export interface GatewayConfigSaveResult {
	config: GatewayConfigView;
	applied: boolean;
}

/** One agent that can be pointed at the gateway, and whether its configuration files already point there. */
export interface AgentRouteView {
	name: string;
	title: string;
	files: string[];
	routed: boolean;
}

/** What `GET /api/gateway/agents` shows: the models the gateway serves and each routable agent's state. */
export interface GatewayAgentsView {
	gatewayUrl?: string;
	running: boolean;
	models: string[];
	agents: AgentRouteView[];
}

/** What routing an agent wrote, in the agent's own words. */
export interface AgentRouteResult {
	files: { file: string; backup?: string; created: boolean }[];
	settings: string[];
	notes: string[];
}

/** What restoring an agent put back and what it removed. */
export interface AgentRestoreResult {
	restored: { file: string; backup: string }[];
	removed: string[];
}

/** What `POST /api/gateway/agents/:name/route` answers. */
export interface RouteAgentResult {
	result: AgentRouteResult;
	agents: AgentRouteView[];
}

/** What `POST /api/gateway/agents/:name/restore` answers. */
export interface RestoreAgentResult {
	result: AgentRestoreResult;
	agents: AgentRouteView[];
}

/** What `POST /api/gateway/reload` answers: whether the gateway picked up its config, and why not. */
export interface GatewayReloadResult {
	applied: boolean;
	message?: string;
}

/** What the gateway has spent, in totals or for one account and model. */
export interface GatewayUsageTotals {
	attempts: number;
	requests: number;
	failures: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
}

/** One account and model's spend. */
export interface GatewayUsageEntry extends GatewayUsageTotals {
	accountId: string;
	provider: string;
	protocol: string;
	model: string;
	lastUsedAt?: number;
}

/** What `GET /api/gateway/usage` answers. */
export interface GatewayUsageView {
	since: number;
	totals: GatewayUsageTotals;
	entries: GatewayUsageEntry[];
}

/** One account of the routing pool, as `GET /api/gateway/pool` shows it. */
export interface GatewayPoolAccountView {
	id: string;
	provider: string;
	weight: number;
	maxConcurrent?: number;
	inFlight: number;
	/** Epoch milliseconds until which the account is benched; `0` when it is not. */
	coolingUntil: number;
	lastStatus?: number;
}

/** What may be said about one account's key: never the key itself. */
export interface GatewayTokenView {
	id: string;
	refreshes: number;
	refreshedAt?: number;
	lastError?: string;
	signedIn?: boolean;
	expiresAt?: number;
}

/** What one account has spent in the quota window it is in right now. */
export interface GatewayQuotaStateView {
	accountId: string;
	windowMs: number;
	resetsAt: number;
	tokens: number;
	requests: number;
	maxTokens?: number;
	maxRequests?: number;
	spent: boolean;
}

/** What `GET /api/gateway/pool` answers. */
export interface GatewayPoolView {
	strategy: string;
	cooldownMs: number;
	accounts: GatewayPoolAccountView[];
	tokens: GatewayTokenView[];
	quotas: GatewayQuotaStateView[];
	/** The routing groups the gateway serves, each with its targets in the order they are tried. */
	groups: GatewayGroupView[];
}

/** What one account's key refresh did. */
export interface GatewayTokenRefresh {
	id: string;
	ok: boolean;
	error?: string;
}

/** What `POST /api/gateway/pool/refresh` answers. */
export interface GatewayPoolRefreshResult {
	refreshed: GatewayTokenRefresh[];
}
