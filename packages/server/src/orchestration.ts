/**
 * Orchestration tools: a parent run hands a self-contained task to a sub-agent that works in its
 * own git worktree, then merges the result or throws it away. The sub-agent is Anvil's own kernel,
 * or an outside agent that speaks ACP, and in both cases it inherits no more authority than the
 * run that delegated. A subagent profile the project defines may fix the model, the tools and the
 * instructions Anvil's own sub-agent works with. Several delegations asked for in one message run
 * side by side.
 */

import type { OutsideAgentConfig } from "@anvil-agent/acp-client";
import type { AgentTool } from "@anvil-agent/agent-core";
import { obj, opt, str } from "@anvil-agent/schema";
import type { SubagentProfile } from "@anvil-agent/subagents";
import { errorMessage, errorResult, textResult } from "@anvil-agent/tools";
import {
	branchExists,
	createWorktree,
	isValidName,
	listWorktrees,
	mergeWorktree,
	removeWorktree,
	type Worktree,
} from "@anvil-agent/worktrees";

export interface SubRunInput {
	cwd: string;
	prompt: string;
	/** The profile the delegation named: the model, the tools and the instructions the sub-agent works with. */
	profile?: SubagentProfile;
	signal?: AbortSignal;
	onTextDelta?: (delta: string) => void;
}

export interface SubRunResult {
	text: string;
	stopReason: string;
	/** The session that recorded what the sub-agent did. */
	sessionId: string;
	/** Where that session is. */
	sessionFile?: string;
	/** What an outside agent reported doing; the built-in kernel's work is in its session file. */
	toolCalls?: { title: string; status: string }[];
	/** The permissions an outside agent asked for, and how they were answered. */
	permissions?: { title: string; effect: string; decision: "allow" | "deny"; rule?: string }[];
	error?: string;
}

/** Runs one sub-agent; the composition root decides which model and gateway it uses. */
export type SubRun = (input: SubRunInput) => Promise<SubRunResult>;

export interface OutsideRunInput extends SubRunInput {
	/** The agent to start, as configured. */
	agent: OutsideAgentConfig;
	/** The name the model asked for it by. */
	name: string;
}

/** Runs one outside agent in a worktree. */
export type OutsideRun = (input: OutsideRunInput) => Promise<SubRunResult>;

export interface OrchestrationOptions {
	/** Any directory inside the repository the worktrees branch off. */
	cwd: string;
	run: SubRun;
	/** Outside agents the delegate tool may hand a worktree to, by name. */
	agents?: Record<string, OutsideAgentConfig>;
	/** The subagent profiles the delegate tool may name. */
	subagents?: readonly SubagentProfile[];
	/** Starts an outside agent. Without it, asking for one is refused. */
	outside?: OutsideRun;
	/** Called for every worktree a delegation creates. */
	onWorktree?: (worktree: Worktree) => void;
}

const delegateParameters = obj({
	task: str({
		description:
			"What the sub-agent must do. It starts with an empty context, so spell out the goal, the files it touches and the definition of done.",
	}),
	name: opt(str({ description: "Worktree name: letters, digits, dot, dash and underscore. Default: a slug of the task." })),
	agent: opt(
		str({
			description:
				"Name of an outside agent to run instead of Anvil's own sub-agent. Omit it to use the built-in kernel.",
		}),
	),
	subagent: opt(
		str({
			description:
				"Name of a subagent profile this project defines: it fixes the model, the tools and the instructions Anvil's own sub-agent works with. Omit it to use the run's own.",
		}),
	),
});

const nameParameters = obj({
	name: str({ description: "Name of the worktree, as reported by the delegate tool." }),
});

/** A report names this many tool calls; the rest are only counted. */
const REPORTED_TOOL_CALLS = 20;

function toolCallLine(calls: { title: string; status: string }[]): string {
	const named = calls
		.slice(0, REPORTED_TOOL_CALLS)
		.map((call) => `${call.title} (${call.status})`)
		.join(", ");
	const rest = calls.length - REPORTED_TOOL_CALLS;
	return rest > 0 ? `tool calls: ${named}, and ${rest} more` : `tool calls: ${named}`;
}

export interface DelegateDetails {
	name?: string;
	path?: string;
	branch?: string;
	sessionId?: string;
	stopReason?: string;
	agent?: string;
	subagent?: string;
}

export interface WorktreeDetails {
	name: string;
}

/** At most four words of the task, lowercased and dash-joined. */
function slug(task: string): string {
	const words = task
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.split(" ")
		.filter((word) => word !== "")
		.slice(0, 4);
	const base = words.join("-").slice(0, 32).replace(/-+$/, "");
	return base === "" ? "task" : base;
}

async function taken(repo: string, name: string): Promise<boolean> {
	if (await branchExists(repo, name)) return true;
	return (await listWorktrees(repo)).some((worktree) => worktree.name === name);
}

async function uniqueName(repo: string, task: string, requested: string | undefined): Promise<string> {
	const base = requested ?? slug(task);
	let candidate = base;
	for (let index = 2; await taken(repo, candidate); index++) candidate = `${base}-${index}`;
	return candidate;
}

/**
 * Picks a name and creates the worktree one delegation at a time. Delegations that start together
 * would otherwise be able to choose the same free name, and one of them would lose the race.
 */
function createWorktreeQueue(): (repo: string, task: string, requested: string | undefined) => Promise<Worktree> {
	let queue: Promise<unknown> = Promise.resolve();
	return (repo, task, requested) => {
		const created = queue.then(async () =>
			createWorktree({ repo, name: await uniqueName(repo, task, requested) }),
		);
		queue = created.then(
			() => undefined,
			() => undefined,
		);
		return created;
	};
}

/** The delegate tool's own description, ending with what this run may hand a worktree to. */
function delegateDescription(agents: Record<string, OutsideAgentConfig>, profiles: readonly SubagentProfile[]): string {
	const base =
		"Hand a self-contained task to a sub-agent that works in its own git worktree on its own branch, and get its final answer back. " +
		"Use it for work that can proceed in parallel with yours or that would otherwise flood this context; the sub-agent cannot delegate further. " +
		"Several delegate calls in one message run side by side, each in a worktree of its own. " +
		"The worktree stays on disk: merge it with worktree_merge or throw it away with worktree_discard.";
	const outside = Object.entries(agents);
	const parts = [base];
	if (outside.length > 0) {
		const list = outside.map(([name, agent]) => `  ${name}: ${agent.description ?? agent.command}`).join("\n");
		parts.push(`With "agent" the task goes to an outside agent instead of Anvil's own kernel:\n${list}`);
	}
	if (profiles.length > 0) {
		const list = profiles
			.map((profile) => `  ${profile.name}: ${profile.description === "" ? "(no description)" : profile.description}`)
			.join("\n");
		parts.push(`With "subagent" Anvil's own sub-agent takes the model, the tools and the instructions of a profile this project defines:\n${list}`);
	}
	return parts.join("\n");
}

function createDelegateTool(options: OrchestrationOptions): AgentTool<typeof delegateParameters, DelegateDetails> {
	const agents = options.agents ?? {};
	const profiles = options.subagents ?? [];
	const runOutside = options.outside;
	const reserveWorktree = createWorktreeQueue();
	return {
		name: "delegate",
		label: "Delegate",
		description: delegateDescription(agents, profiles),
		parameters: delegateParameters,
		executionMode: "parallel",
		async execute(_toolCallId, params, signal, onUpdate) {
			if (params.name !== undefined && !isValidName(params.name)) {
				return errorResult(
					`Invalid worktree name "${params.name}": use letters, digits, dot, dash and underscore, starting with a letter or a digit.`,
					{ name: params.name },
				);
			}
			const agentName = params.agent;
			const outsideAgent = agentName === undefined ? undefined : agents[agentName];
			if (agentName !== undefined) {
				if (outsideAgent === undefined) {
					const known = Object.keys(agents);
					return errorResult(
						`Unknown outside agent "${agentName}". ${
							known.length === 0 ? "No outside agents are configured." : `Configured agents: ${known.join(", ")}.`
						}`,
						{ agent: agentName },
					);
				}
				if (runOutside === undefined) {
					return errorResult("This run cannot start outside agents.", { agent: agentName });
				}
			}
			const profileName = params.subagent;
			const profile = profileName === undefined ? undefined : profiles.find((entry) => entry.name === profileName);
			if (profileName !== undefined) {
				if (profile === undefined) {
					const known = profiles.map((entry) => entry.name);
					return errorResult(
						`Unknown subagent "${profileName}". ${
							known.length === 0
								? "This project defines no subagents in .anvil/subagents."
								: `Known subagents: ${known.join(", ")}.`
						}`,
						{ subagent: profileName },
					);
				}
				if (agentName !== undefined) {
					return errorResult(
						`"agent" and "subagent" cannot both be named: a subagent profile only shapes Anvil's own sub-agent.`,
						{ agent: agentName, subagent: profileName },
					);
				}
			}
			let worktree: Worktree;
			try {
				worktree = await reserveWorktree(options.cwd, params.task, params.name);
			} catch (error) {
				return errorResult(`Could not create a worktree: ${errorMessage(error)}`, {});
			}
			options.onWorktree?.(worktree);

			let streamed = "";
			const input: SubRunInput = {
				cwd: worktree.path,
				prompt: params.task,
				...(profile === undefined ? {} : { profile }),
				...(signal === undefined ? {} : { signal }),
				onTextDelta: (delta) => {
					streamed += delta;
					onUpdate?.(textResult(streamed, { name: worktree.name, path: worktree.path, branch: worktree.branch }));
				},
			};
			const result =
				agentName !== undefined && outsideAgent !== undefined && runOutside !== undefined
					? await runOutside({ ...input, name: agentName, agent: outsideAgent })
					: await options.run(input);

			const details: DelegateDetails = {
				name: worktree.name,
				path: worktree.path,
				branch: worktree.branch,
				sessionId: result.sessionId,
				stopReason: result.stopReason,
				...(agentName === undefined ? {} : { agent: agentName }),
				...(profileName === undefined ? {} : { subagent: profileName }),
			};
			const report = [
				result.text.trim(),
				`worktree: ${worktree.path}`,
				`branch: ${worktree.branch}`,
				...(agentName === undefined ? [] : [`agent: ${agentName}`]),
				...(profileName === undefined ? [] : [`subagent: ${profileName}`]),
				...(result.sessionFile === undefined ? [] : [`session: ${result.sessionFile}`]),
				...(result.toolCalls === undefined || result.toolCalls.length === 0
					? []
					: [toolCallLine(result.toolCalls)]),
				...(result.permissions === undefined
					? []
					: result.permissions
							.filter((permission) => permission.decision === "deny")
							.map(
								(permission) =>
									`refused: ${permission.title} (${permission.effect})${permission.rule === undefined ? "" : ` by a rule: ${permission.rule}`}`,
							)),
			].join("\n");
			if (result.error !== undefined) {
				const who = agentName === undefined ? "The sub-agent" : `The outside agent "${agentName}"`;
				return errorResult(`${report}\n\n${who} failed: ${result.error}`, details);
			}
			return textResult(`${report}\n\nMerge it with worktree_merge or throw it away with worktree_discard.`, details);
		},
	};
}

function createMergeTool(options: OrchestrationOptions): AgentTool<typeof nameParameters, WorktreeDetails> {
	return {
		name: "worktree_merge",
		label: "Merge worktree",
		description: "Merge the branch of a delegated worktree into the branch this run is on. A conflict is reported, not resolved.",
		parameters: nameParameters,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			try {
				const output = (await mergeWorktree(options.cwd, params.name)).trim();
				return textResult(output === "" ? `Merged the worktree "${params.name}".` : output, { name: params.name });
			} catch (error) {
				return errorResult(errorMessage(error), { name: params.name });
			}
		},
	};
}

function createDiscardTool(options: OrchestrationOptions): AgentTool<typeof nameParameters, WorktreeDetails> {
	return {
		name: "worktree_discard",
		label: "Discard worktree",
		description: "Delete a delegated worktree and its branch, throwing away everything the sub-agent produced.",
		parameters: nameParameters,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			try {
				await removeWorktree(options.cwd, params.name, { discard: true });
				return textResult(`Discarded the worktree "${params.name}" and its branch.`, { name: params.name });
			} catch (error) {
				return errorResult(errorMessage(error), { name: params.name });
			}
		},
	};
}

export function createOrchestrationTools(options: OrchestrationOptions): AgentTool<any>[] {
	return [createDelegateTool(options), createMergeTool(options), createDiscardTool(options)];
}
