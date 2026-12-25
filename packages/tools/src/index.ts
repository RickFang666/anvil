import type { AgentTool } from "@anvil-agent/agent-core";
import { type BashToolOptions, createBashTool } from "./bash.ts";
import { createEditTool } from "./edit.ts";
import { createGlobTool } from "./glob.ts";
import { createGrepTool } from "./grep.ts";
import type { WorkspaceHost } from "./host.ts";
import { createReadTool } from "./read.ts";
import { createWorkspace, type Workspace } from "./workspace.ts";
import { createWriteTool } from "./write.ts";

export { type BashDetails, type BashToolOptions, createBashTool } from "./bash.ts";
export { type EditDetails, createEditTool } from "./edit.ts";
export { createGlobMatcher, type GlobDetails, createGlobTool } from "./glob.ts";
export { type GrepDetails, type GrepMatch, createGrepTool } from "./grep.ts";
export type { HostCommand, HostCommandResult, WorkspaceHost } from "./host.ts";
export { imageContent, imageMimeType, MAX_IMAGE_BYTES, readImageFile } from "./image.ts";
export { type ReadDetails, createReadTool } from "./read.ts";
export { createWorkspace, type Workspace } from "./workspace.ts";
export { type WriteDetails, createWriteTool } from "./write.ts";
export { errorMessage, errorResult, textResult } from "./result.ts";
export { IGNORED_DIRECTORIES, walkFiles, type WalkOptions } from "./walk.ts";
export { truncateTail, type TruncationResult } from "./vendor/truncate.ts";

/**
 * The workspace tools the kernel exposes: read, write, edit, bash, glob and grep. A host takes over
 * the parts it owns; glob and grep always walk the local tree, because a host cannot list one.
 */
export function createWorkspaceTools(
	workspace: Workspace,
	host?: WorkspaceHost,
	options: BashToolOptions = {},
): AgentTool<any>[] {
	return [
		createReadTool(workspace, host),
		createWriteTool(workspace, host),
		createEditTool(workspace, host),
		createBashTool(workspace, host, options),
		createGlobTool(workspace),
		createGrepTool(workspace),
	];
}
