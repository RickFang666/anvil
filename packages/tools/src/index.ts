import type { AgentTool } from "@anvil/agent-core";
import { createBashTool } from "./bash.ts";
import { createEditTool } from "./edit.ts";
import { createGlobTool } from "./glob.ts";
import { createGrepTool } from "./grep.ts";
import { createReadTool } from "./read.ts";
import { createWorkspace, type Workspace } from "./workspace.ts";
import { createWriteTool } from "./write.ts";

export { type BashDetails, createBashTool } from "./bash.ts";
export { type EditDetails, createEditTool } from "./edit.ts";
export { createGlobMatcher, type GlobDetails, createGlobTool } from "./glob.ts";
export { type GrepDetails, type GrepMatch, createGrepTool } from "./grep.ts";
export { type ReadDetails, createReadTool } from "./read.ts";
export { createWorkspace, type Workspace } from "./workspace.ts";
export { type WriteDetails, createWriteTool } from "./write.ts";
export { errorMessage, errorResult, textResult } from "./result.ts";
export { IGNORED_DIRECTORIES, walkFiles, type WalkOptions } from "./walk.ts";
export { truncateTail, type TruncationResult } from "./vendor/truncate.ts";

/** The workspace tools the kernel exposes: read, write, edit, bash, glob and grep. */
export function createWorkspaceTools(workspace: Workspace): AgentTool<any>[] {
	return [
		createReadTool(workspace),
		createWriteTool(workspace),
		createEditTool(workspace),
		createBashTool(workspace),
		createGlobTool(workspace),
		createGrepTool(workspace),
	];
}
