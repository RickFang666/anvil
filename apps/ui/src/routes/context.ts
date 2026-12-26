import type { Workspace } from "@anvil-agent/tools";
import type { RunRegistry } from "../registry.ts";
import type { UiRunOptions } from "../server.ts";

/** What every route may reach: the workspace, the sessions, the runs, and the options a run starts from. */
export interface ApiContext {
	/** The workspace root, absolute. */
	cwd: string;
	sessionDir: string;
	workspace: Workspace;
	run: UiRunOptions;
	registry: RunRegistry;
	/** What a session allowed for good: the `tool:effect` keys that no longer ask. */
	sessionApprovals: Map<string, Set<string>>;
	logger?: (message: string) => void;
}
