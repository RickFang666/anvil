/**
 * Orchestration tools: a parent run hands a self-contained task to a sub-agent that works in its
 * own git worktree, then merges the result or throws it away.
 */

import type { AgentTool } from "@anvil/agent-core";
import { obj, opt, str } from "@anvil/schema";
import { errorMessage, errorResult, textResult } from "@anvil/tools";
import {
	branchExists,
	createWorktree,
	isValidName,
	listWorktrees,
	mergeWorktree,
	removeWorktree,
	type Worktree,
} from "@anvil/worktrees";

export interface SubRunInput {
	cwd: string;
	prompt: string;
	signal?: AbortSignal;
	onTextDelta?: (delta: string) => void;
}

export interface SubRunResult {
	text: string;
	stopReason: string;
	sessionId: string;
	sessionFile: string;
	error?: string;
}

/** Runs one sub-agent; the composition root decides which model and gateway it uses. */
export type SubRun = (input: SubRunInput) => Promise<SubRunResult>;

export interface OrchestrationOptions {
	/** Any directory inside the repository the worktrees branch off. */
	cwd: string;
	run: SubRun;
	/** Called for every worktree a delegation creates. */
	onWorktree?: (worktree: Worktree) => void;
}

const delegateParameters = obj({
	task: str({
		description:
			"What the sub-agent must do. It starts with an empty context, so spell out the goal, the files it touches and the definition of done.",
	}),
	name: opt(str({ description: "Worktree name: letters, digits, dot, dash and underscore. Default: a slug of the task." })),
});

const nameParameters = obj({
	name: str({ description: "Name of the worktree, as reported by the delegate tool." }),
});

export interface DelegateDetails {
	name?: string;
	path?: string;
	branch?: string;
	sessionId?: string;
	stopReason?: string;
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

function createDelegateTool(options: OrchestrationOptions): AgentTool<typeof delegateParameters, DelegateDetails> {
	return {
		name: "delegate",
		label: "Delegate",
		description:
			"Hand a self-contained task to a sub-agent that works in its own git worktree on its own branch, and get its final answer back. " +
			"Use it for work that can proceed in parallel with yours or that would otherwise flood this context; the sub-agent cannot delegate further. " +
			"The worktree stays on disk: merge it with worktree_merge or throw it away with worktree_discard.",
		parameters: delegateParameters,
		executionMode: "sequential",
		async execute(_toolCallId, params, signal, onUpdate) {
			if (params.name !== undefined && !isValidName(params.name)) {
				return errorResult(
					`Invalid worktree name "${params.name}": use letters, digits, dot, dash and underscore, starting with a letter or a digit.`,
					{ name: params.name },
				);
			}
			let worktree: Worktree;
			try {
				worktree = await createWorktree({ repo: options.cwd, name: await uniqueName(options.cwd, params.task, params.name) });
			} catch (error) {
				return errorResult(`Could not create a worktree: ${errorMessage(error)}`, {});
			}
			options.onWorktree?.(worktree);

			let streamed = "";
			const result = await options.run({
				cwd: worktree.path,
				prompt: params.task,
				...(signal === undefined ? {} : { signal }),
				onTextDelta: (delta) => {
					streamed += delta;
					onUpdate?.(textResult(streamed, { name: worktree.name, path: worktree.path, branch: worktree.branch }));
				},
			});

			const details: DelegateDetails = {
				name: worktree.name,
				path: worktree.path,
				branch: worktree.branch,
				sessionId: result.sessionId,
				stopReason: result.stopReason,
			};
			const report = [
				result.text.trim(),
				`worktree: ${worktree.path}`,
				`branch: ${worktree.branch}`,
				`session: ${result.sessionFile}`,
			].join("\n");
			if (result.error !== undefined) {
				return errorResult(`${report}\n\nThe sub-agent failed: ${result.error}`, details);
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
