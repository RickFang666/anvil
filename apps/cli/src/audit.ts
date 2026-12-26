/**
 * Governance commands: `anvil audit` reads every session of a workspace — Anvil's own runs and
 * outside ACP agents alike — and reports what each one did, what a policy refused and what it
 * spent; `anvil policy` lists, installs and tries the permission rules in `.anvil/config.json`.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { checkpointDir, createCheckpointStore } from "@anvil-agent/checkpoints";
import { loadConfig, parseConfig } from "@anvil-agent/config";
import {
	createPolicy,
	describeRule,
	disposition,
	isPermissionMode,
	matchRule,
	parsePolicyRules,
	PERMISSION_MODES,
	POLICY_TEMPLATES,
	policyTemplate,
	rulesFromTemplates,
	type PermissionMode,
	type PolicyRule,
	type RuleEffect,
	type ToolEffect,
} from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import {
	listSessions,
	loadExport,
	resolveSessionFile,
	transcriptUsage,
	type ExportedSession,
} from "@anvil-agent/session";
import { createWorkspace } from "@anvil-agent/tools";

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------------
// anvil audit
// ---------------------------------------------------------------------------------------------

export interface AuditToolCount {
	name: string;
	count: number;
}

export interface AuditDenial {
	tool: string;
	effect?: string;
	mode?: string;
	reason?: string;
	/** What the rule that refused the call says about itself, e.g. `path "**\/.env"`. */
	rule?: string;
}

export interface AuditSessionReport {
	id: string;
	file?: string;
	title?: string;
	/** Name of the outside agent (provider `acp`), when the session is an outside agent's run. */
	agent?: string;
	/** `provider/model` of an Anvil run. */
	model?: string;
	/** Timestamp of the session's first entry, in epoch milliseconds. */
	startedAt?: number;
	/** Timestamp of the newest entry or event, in epoch milliseconds. */
	lastAt?: number;
	tools: AuditToolCount[];
	denied: AuditDenial[];
	/** Checkpoint entries recorded for the session under `<cwd>/.anvil/checkpoints/<id>`. */
	filesChanged?: number;
	/** The paths those checkpoints cover, each once, in the order first changed. */
	files?: string[];
	tokens?: number;
	cost?: number;
}

export interface AuditTotals {
	sessions: number;
	tools: number;
	denied: number;
	tokens: number;
	cost: number;
}

export interface AuditReport {
	/** The cutoff `--since` applied, as an ISO timestamp. Omitted when `--since` was not given. */
	since?: string;
	totals: AuditTotals;
	sessions: AuditSessionReport[];
}

const SINCE_UNITS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };

/** The cutoff an `--since` value names: an ISO date, or a duration like `7d` or `12h` before now. */
export function parseSince(value: string, now: number = Date.now()): number {
	const duration = /^(\d+)([dhms])$/.exec(value);
	if (duration !== null) {
		const cutoff = now - Number(duration[1]) * (SINCE_UNITS[duration[2] as string] as number);
		if (!Number.isFinite(cutoff)) throw new Error(`invalid --since ${value}; the duration is out of range`);
		return cutoff;
	}
	const parsed = Date.parse(value);
	if (Number.isNaN(parsed)) {
		throw new Error(`invalid --since ${value}; expected an ISO date like 2026-12-26 or a duration like 7d or 12h`);
	}
	return parsed;
}

function shortId(id: string): string {
	return id.length > 8 ? id.slice(0, 8) : id;
}

function usd(value: number): string {
	if (value === 0) return "$0";
	return value < 0.01 ? `$${value.toFixed(6)}` : `$${value.toFixed(4)}`;
}

function sortedCounts(counts: Map<string, number>): AuditToolCount[] {
	return [...counts.entries()]
		.map(([name, count]) => ({ name, count }))
		.sort((left, right) => right.count - left.count || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

function toolsFromEvents(events: readonly DomainEvent[]): AuditToolCount[] {
	const counts = new Map<string, number>();
	const started = new Set<string>();
	for (const event of events) {
		if (event.type !== "tool.started") continue;
		started.add(event.toolCallId);
		counts.set(event.tool, (counts.get(event.tool) ?? 0) + 1);
	}
	// A log that lost its tool.started lines still says which calls finished.
	for (const event of events) {
		if (event.type !== "tool.finished" || started.has(event.toolCallId)) continue;
		counts.set(event.tool, (counts.get(event.tool) ?? 0) + 1);
	}
	return sortedCounts(counts);
}

function toolsFromTranscript(transcript: ExportedSession["transcript"]): AuditToolCount[] {
	const counts = new Map<string, number>();
	for (const { message: entry } of transcript) {
		if (entry.role !== "assistant") continue;
		for (const part of entry.content) {
			if (part.type === "toolCall") counts.set(part.name, (counts.get(part.name) ?? 0) + 1);
		}
	}
	return sortedCounts(counts);
}

const DENIAL_REASONS = new Set(["mode_read_only", "approval_denied", "no_approver", "rule_denied"]);

function deniedFromEvents(events: readonly DomainEvent[]): AuditDenial[] {
	const denied: AuditDenial[] = [];
	for (const event of events) {
		if (event.type !== "policy.denied") continue;
		denied.push({
			tool: event.tool,
			effect: event.effect,
			mode: event.mode,
			reason: event.reason,
			...(event.rule === undefined ? {} : { rule: event.rule }),
		});
	}
	return denied;
}

/** Without an event log, a refused call is still visible as the policy denial in its tool result. */
function deniedFromTranscript(transcript: ExportedSession["transcript"]): AuditDenial[] {
	const denied: AuditDenial[] = [];
	for (const { message: entry } of transcript) {
		if (entry.role !== "toolResult" || entry.isError !== true) continue;
		const details = entry.details;
		if (typeof details !== "object" || details === null || Array.isArray(details)) continue;
		const record = details as Record<string, unknown>;
		if (typeof record.tool !== "string" || typeof record.effect !== "string" || typeof record.mode !== "string") {
			continue;
		}
		if (typeof record.reason !== "string" || !DENIAL_REASONS.has(record.reason)) continue;
		denied.push({
			tool: record.tool,
			effect: record.effect,
			mode: record.mode,
			reason: record.reason,
			...(typeof record.rule === "string" ? { rule: record.rule } : {}),
		});
	}
	return denied;
}

/** One session file as the audit report carries it. */
async function auditSession(file: string, cwd: string): Promise<AuditSessionReport> {
	const exported = await loadExport(file);
	const events = exported.events;

	const startedAt = exported.entries[0]?.timestamp;
	const lastEntry = exported.entries.at(-1)?.timestamp ?? 0;
	const lastEvent = events.reduce((max, event) => Math.max(max, event.timestamp), 0);
	const lastAt = Math.max(lastEntry, lastEvent, startedAt ?? 0);

	let tools = toolsFromEvents(events);
	if (tools.length === 0) tools = toolsFromTranscript(exported.transcript);

	let denied = deniedFromEvents(events);
	if (denied.length === 0) denied = deniedFromTranscript(exported.transcript);

	const checkpoints = await createCheckpointStore(checkpointDir(cwd, exported.id), createWorkspace(cwd)).list();
	const files = [...new Set(checkpoints.map((entry) => entry.path))];

	const usage = transcriptUsage(exported.transcript);
	const isOutsideAgent = exported.model.provider === "acp";

	return {
		id: exported.id,
		file: exported.file,
		...(exported.title === undefined ? {} : { title: exported.title }),
		...(isOutsideAgent
			? { agent: exported.model.model }
			: { model: `${exported.model.provider}/${exported.model.model}` }),
		...(startedAt === undefined ? {} : { startedAt }),
		lastAt,
		tools,
		denied,
		...(checkpoints.length === 0 ? {} : { filesChanged: checkpoints.length, files }),
		...(usage === undefined ? {} : { tokens: usage.totalTokens, cost: usage.cost }),
	};
}

function totalsOf(sessions: readonly AuditSessionReport[]): AuditTotals {
	const totals: AuditTotals = { sessions: sessions.length, tools: 0, denied: 0, tokens: 0, cost: 0 };
	for (const session of sessions) {
		totals.tools += session.tools.reduce((sum, tool) => sum + tool.count, 0);
		totals.denied += session.denied.length;
		totals.tokens += session.tokens ?? 0;
		totals.cost += session.cost ?? 0;
	}
	return totals;
}

interface Column {
	title: string;
	width: number;
	align: "left" | "right";
}

const COLUMNS: readonly Column[] = [
	{ title: "session", width: 8, align: "left" },
	{ title: "title", width: 34, align: "left" },
	{ title: "agent / model", width: 30, align: "left" },
	{ title: "tools", width: 5, align: "right" },
	{ title: "denied", width: 6, align: "right" },
	{ title: "files", width: 5, align: "right" },
	{ title: "tokens", width: 8, align: "right" },
	{ title: "cost", width: 10, align: "right" },
];

function cell(value: string, width: number, align: "left" | "right"): string {
	const text = value.length > width ? `${value.slice(0, width - 1)}…` : value;
	return align === "right" ? text.padStart(width, " ") : text.padEnd(width, " ");
}

function formatRow(values: readonly string[]): string {
	return COLUMNS.map((column, index) => cell(values[index] ?? "", column.width, column.align))
		.join("  ")
		.trimEnd();
}

function printAudit(report: AuditReport, options: { single: boolean }): void {
	const { sessions, totals } = report;
	if (options.single && sessions.length === 1) {
		const only = sessions[0] as AuditSessionReport;
		console.log(`session ${only.id}${only.title === undefined ? "" : `  ${only.title}`}`);
		const who = only.agent === undefined ? (only.model ?? "-") : `agent ${only.agent}`;
		const when = [
			...(only.startedAt === undefined ? [] : [`started ${new Date(only.startedAt).toISOString()}`]),
			...(only.lastAt === undefined ? [] : [`last ${new Date(only.lastAt).toISOString()}`]),
		];
		console.log([who, ...when].join("  ·  "));
		console.log("");
	}
	console.log(COLUMNS.map((column) => cell(column.title.toUpperCase(), column.width, column.align)).join("  ").trimEnd());
	for (const session of sessions) {
		const toolCount = session.tools.reduce((sum, tool) => sum + tool.count, 0);
		const who = session.agent !== undefined ? `agent ${session.agent}` : (session.model ?? "-");
		console.log(
			formatRow([
				shortId(session.id),
				session.title ?? "(untitled)",
				who,
				String(toolCount),
				String(session.denied.length),
				session.filesChanged === undefined ? "-" : String(session.filesChanged),
				session.tokens === undefined ? "-" : String(session.tokens),
				session.cost === undefined ? "-" : usd(session.cost),
			]),
		);
	}
	const files = sessions.reduce((sum, session) => sum + (session.filesChanged ?? 0), 0);
	console.log(
		formatRow([
			"TOTAL",
			`${totals.sessions} session(s)`,
			"",
			String(totals.tools),
			String(totals.denied),
			String(files),
			String(totals.tokens),
			usd(totals.cost),
		]),
	);

	if (totals.denied === 0) {
		console.log("\nDenied actions: none");
		return;
	}
	console.log(`\nDenied actions (${totals.denied}):`);
	for (const session of sessions) {
		for (const denial of session.denied) {
			const parts = [
				`tool=${denial.tool}`,
				...(denial.effect === undefined ? [] : [`effect=${denial.effect}`]),
				...(denial.mode === undefined ? [] : [`mode=${denial.mode}`]),
				...(denial.reason === undefined ? [] : [`reason=${denial.reason}`]),
				...(denial.rule === undefined ? [] : [`rule: ${denial.rule}`]),
			];
			console.log(`  ${shortId(session.id)}  ${parts.join("  ")}`);
		}
	}
}

/**
 * `anvil audit [--cwd <dir>] [--session <id|file>] [--since <iso|Nd|Nh>] [--session-dir <dir>]
 * [--json] [--fail-on-deny]`. One report over the workspace's sessions: tool calls, policy
 * denials, checkpointed files and what each session spent. `--fail-on-deny` makes a CI job fail
 * when any action was refused.
 */
export async function auditCommand(positionals: readonly string[], flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const sessionDir =
		flags["session-dir"] === undefined ? join(cwd, ".anvil", "sessions") : resolve(flags["session-dir"]);
	const since = flags.since === undefined ? undefined : parseSince(flags.since);
	const json = flags.json === "true";
	const failOnDeny = flags["fail-on-deny"] === "true";

	const target = flags.session ?? positionals[1];
	let files: string[];
	if (target !== undefined) {
		if (target === "true") throw new Error("--session needs a session id or file");
		files = [await resolveSessionFile(sessionDir, target)];
	} else {
		files = (await listSessions(sessionDir)).map((summary) => summary.file);
	}

	const sessions: AuditSessionReport[] = [];
	for (const file of files) {
		const report = await auditSession(file, cwd);
		if (since !== undefined && (report.lastAt ?? 0) < since) continue;
		sessions.push(report);
	}

	const totals = totalsOf(sessions);
	const report: AuditReport = {
		...(since === undefined ? {} : { since: new Date(since).toISOString() }),
		totals,
		sessions,
	};

	if (json) {
		console.log(JSON.stringify(report, null, 2));
	} else if (sessions.length === 0) {
		if (files.length === 0) console.log(`no sessions in ${sessionDir}`);
		else console.log(`no sessions active since ${new Date(since as number).toISOString()} in ${sessionDir}`);
	} else {
		printAudit(report, { single: target !== undefined });
	}

	if (failOnDeny && totals.denied > 0) process.exitCode = 1;
}

// ---------------------------------------------------------------------------------------------
// anvil policy
// ---------------------------------------------------------------------------------------------

export interface PolicyTemplateSummary {
	id: string;
	title: string;
	description: string;
	ruleCount: number;
}

export interface PolicyInitResult {
	/** The project configuration file that was written. */
	file: string;
	/** Template ids that were applied, in the order they were applied. */
	templates: string[];
	/** Whether the existing rules were replaced instead of added to. */
	replaced: boolean;
	/** Rules that were written: every rule of the templates, or only the ones not already there. */
	added: PolicyRule[];
	/** Rules that were already present and left as they were. */
	skipped: number;
	/** Every rule the file now holds. */
	rules: PolicyRule[];
}

export type PolicyTestVerdict = "allow" | "deny" | "ask";

export type PolicyTestReason =
	| "rule_denied"
	| "mode_read_only"
	| "rule_ask"
	| "mode_requires_approval"
	| "rule_allows"
	| "mode_allows";

export interface PolicyTestResult {
	tool: string;
	path?: string;
	command?: string;
	/** What the tool does: read, write or execute. */
	effect: ToolEffect;
	mode: PermissionMode;
	verdict: PolicyTestVerdict;
	/** What the rule that decided the call says about itself. Set only when a rule decided. */
	rule?: string;
	ruleEffect?: RuleEffect;
	reason: PolicyTestReason;
	/** One sentence a person can read. */
	explanation: string;
}

function policyTemplates(flags: Record<string, string>): void {
	const templates: PolicyTemplateSummary[] = POLICY_TEMPLATES.map((template) => ({
		id: template.id,
		title: template.title,
		description: template.description,
		ruleCount: template.rules.length,
	}));
	if (flags.json === "true") {
		console.log(JSON.stringify(templates, null, 2));
		return;
	}
	for (const template of templates) {
		console.log(
			`${template.id}  (${template.ruleCount} rule${template.ruleCount === 1 ? "" : "s"})  ${template.title}`,
		);
		console.log(`  ${template.description}`);
	}
	console.log("\napply one with: anvil policy init --template <id> [--template <id>...]");
}

function ruleKey(rule: PolicyRule): string {
	return JSON.stringify([rule.tool ?? null, rule.path ?? null, rule.command ?? null, rule.effect]);
}

async function policyInit(
	flags: Record<string, string>,
	repeated: Record<string, string[]>,
	positionals: readonly string[],
): Promise<void> {
	const available = POLICY_TEMPLATES.map((template) => template.id).join(", ");
	if (flags.template === "true") throw new Error(`--template needs a template id; available templates: ${available}`);
	const raw: string[] = [...(repeated.template ?? [])];
	if (flags.template !== undefined && !raw.includes(flags.template)) raw.push(flags.template);
	// `anvil policy init protect-secrets` also works: extra positionals name templates.
	for (const value of positionals.slice(2)) raw.push(value);
	const ids = [
		...new Set(
			raw
				.flatMap((value) => value.split(","))
				.map((id) => id.trim())
				.filter((id) => id.length > 0),
		),
	];
	if (ids.length === 0) throw new Error(`anvil policy init needs --template <id>; available templates: ${available}`);

	const cwd = resolve(flags.cwd ?? process.cwd());
	const file = join(cwd, ".anvil", "config.json");
	const replace = flags.replace === "true";
	const json = flags.json === "true";
	const incoming = rulesFromTemplates(ids);

	let settings: Record<string, unknown> = {};
	let existingText: string | undefined;
	try {
		existingText = await readFile(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`cannot read ${file}: ${message(error)}`);
	}
	if (existingText !== undefined) {
		const text = existingText.charCodeAt(0) === 0xfeff ? existingText.slice(1) : existingText;
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch (error) {
			throw new Error(`${file} is not valid JSON: ${message(error)}`);
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			throw new Error(`${file} must hold a JSON object`);
		}
		settings = parsed as Record<string, unknown>;
	}

	let current: PolicyRule[] = [];
	if (!replace && settings.rules !== undefined) {
		try {
			current = parsePolicyRules(settings.rules);
		} catch (error) {
			throw new Error(`${file}: "rules" must be ${message(error)}`);
		}
	}

	let added: PolicyRule[];
	let rules: PolicyRule[];
	if (replace) {
		added = incoming;
		rules = incoming;
	} else {
		const seen = new Set(current.map(ruleKey));
		added = [];
		for (const rule of incoming) {
			const key = ruleKey(rule);
			if (seen.has(key)) continue;
			seen.add(key);
			added.push(rule);
		}
		rules = [...current, ...added];
	}
	const skipped = replace ? 0 : incoming.length - added.length;

	const text = `${JSON.stringify({ ...settings, rules }, null, 2)}\n`;
	// The file is rewritten as a whole, so it has to be a configuration a run can read back.
	parseConfig(text, file);
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, text, "utf-8");

	if (json) {
		const result: PolicyInitResult = { file, templates: ids, replaced: replace, added, skipped, rules };
		console.log(JSON.stringify(result, null, 2));
		return;
	}
	if (replace) {
		console.log(`replaced the rules in ${file} with ${rules.length} rule(s) from ${ids.join(", ")}`);
	} else if (added.length === 0) {
		console.log(`no rules added to ${file}: all ${incoming.length} rule(s) from ${ids.join(", ")} are already present`);
	} else {
		const note = skipped === 0 ? "" : ` (${skipped} already present)`;
		console.log(`added ${added.length} rule(s) to ${file} from ${ids.join(", ")}${note}`);
	}
	for (const rule of added) console.log(`  ${rule.effect.padEnd(5, " ")}  ${describeRule(rule)}`);
}

async function policyTest(flags: Record<string, string>): Promise<void> {
	const tool = flags.tool;
	if (tool === undefined || tool === "true" || tool.trim() === "") {
		throw new Error("anvil policy test needs --tool <name>");
	}
	if (flags.path === "true") throw new Error("--path needs a path");
	if (flags.command === "true") throw new Error("--command needs a command");
	const path = flags.path;
	const command = flags.command;

	let homeDir: string | undefined;
	if (flags.home !== undefined) {
		if (flags.home === "true") throw new Error("--home needs a directory");
		homeDir = resolve(flags.home);
	}
	const cwd = resolve(flags.cwd ?? process.cwd());
	const { config } = await loadConfig(cwd, homeDir === undefined ? {} : { homeDir });

	let mode: PermissionMode;
	if (flags.mode !== undefined) {
		if (!isPermissionMode(flags.mode)) {
			throw new Error(`unknown --mode ${flags.mode}; expected one of ${PERMISSION_MODES.join(", ")}`);
		}
		mode = flags.mode;
	} else {
		mode = config.permission ?? "approval-required";
	}

	const params = {
		...(path === undefined ? {} : { path }),
		...(command === undefined ? {} : { command }),
	};
	const rules = config.rules ?? [];
	const policy = createPolicy({ mode, rules });
	const effect = policy.effectOf({ name: tool });
	const modeVerdict = policy.disposition(effect);
	const rule = matchRule(rules, tool, params);

	let verdict: PolicyTestVerdict;
	let reason: PolicyTestReason;
	let decidingRule: PolicyRule | undefined;
	if (rule?.effect === "deny") {
		verdict = "deny";
		reason = "rule_denied";
		decidingRule = rule;
	} else if (modeVerdict === "deny") {
		verdict = "deny";
		reason = "mode_read_only";
	} else if (rule?.effect === "ask") {
		verdict = "ask";
		reason = "rule_ask";
		decidingRule = rule;
	} else if (modeVerdict === "approve" && rule?.effect !== "allow") {
		verdict = "ask";
		reason = "mode_requires_approval";
	} else if (rule?.effect === "allow") {
		verdict = "allow";
		reason = "rule_allows";
		decidingRule = rule;
	} else {
		verdict = "allow";
		reason = "mode_allows";
	}

	const call = `the ${effect} tool "${tool}"${path === undefined ? "" : ` on "${path}"`}${command === undefined ? "" : ` running "${command}"`}`;
	const decidingText = decidingRule === undefined ? "" : describeRule(decidingRule);
	let explanation: string;
	switch (reason) {
		case "rule_denied":
			explanation = `deny: ${call} is refused by a rule that forbids ${decidingText} (mode ${mode}).`;
			break;
		case "mode_read_only":
			explanation = `deny: ${call} is refused in ${mode} mode${rule === undefined ? "" : `; rule ${describeRule(rule)} does not widen a mode`}.`;
			break;
		case "rule_ask":
			explanation = `ask: ${call} needs approval because rule ${decidingText} asks first (mode ${mode}).`;
			break;
		case "mode_requires_approval":
			explanation = `ask: ${call} needs approval in ${mode} mode and no rule matches.`;
			break;
		case "rule_allows":
			explanation = `allow: ${call} is allowed by rule ${decidingText} (mode ${mode}).`;
			break;
		case "mode_allows":
			explanation = `allow: ${call} is allowed in ${mode} mode and no rule matches.`;
			break;
	}

	const result: PolicyTestResult = {
		tool,
		...(path === undefined ? {} : { path }),
		...(command === undefined ? {} : { command }),
		effect,
		mode,
		verdict,
		...(decidingRule === undefined ? {} : { rule: describeRule(decidingRule), ruleEffect: decidingRule.effect }),
		reason,
		explanation,
	};

	if (flags.json === "true") console.log(JSON.stringify(result, null, 2));
	else console.log(explanation);

	if (flags["fail-on-deny"] === "true" && verdict === "deny") process.exitCode = 1;
}

/**
 * `anvil policy templates [--json]`, `anvil policy init --template <id> [...] [--cwd <dir>]
 * [--replace] [--json]` and `anvil policy test --tool <name> [--path <path>] [--command <cmd>]
 * [--mode <mode>] [--cwd <dir>] [--json] [--fail-on-deny]`.
 *
 * `positionals` is the whole argv positionals list, so `positionals[0]` is `policy` and
 * `positionals[1]` names the subcommand. `repeated` carries every value of a flag that may repeat
 * (`--template`), so `anvil policy init --template a --template b` applies both.
 */
export async function policyCommand(
	positionals: readonly string[],
	flags: Record<string, string>,
	repeated: Record<string, string[]> = {},
): Promise<void> {
	const sub = positionals[1];
	if (sub === undefined) throw new Error("anvil policy needs a subcommand: templates, init or test");
	if (sub === "templates") {
		policyTemplates(flags);
		return;
	}
	if (sub === "init") {
		await policyInit(flags, repeated, positionals);
		return;
	}
	if (sub === "test") {
		await policyTest(flags);
		return;
	}
	throw new Error(`unknown policy command "${sub}"; expected templates, init or test`);
}
