import type { Workspace } from "@anvil-agent/tools";
import type { RunRegistry } from "../registry.ts";
import type { UiRunOptions } from "../server.ts";
import type { Projects } from "./projects.ts";

/** What a route may ask of the gateway this UI talks to, or started in-process from `.anvil/gateway.json`. */
export interface GatewayControl {
	/** True when this UI started the gateway itself from the active project's `.anvil/gateway.json`. */
	readonly auto: boolean;
	/** Whether the gateway URL answers its health route right now. */
	running(): Promise<boolean>;
	/** Re-reads `.anvil/gateway.json`: reloads a gateway that answers, or starts the in-process one. */
	reload(): Promise<void>;
}

/** What every route may reach: the workspace, the sessions, the runs, and the options a run starts from. */
export interface ApiContext {
	/** The workspace root, absolute. Moves when the active project is switched. */
	cwd: string;
	sessionDir: string;
	workspace: Workspace;
	run: UiRunOptions;
	registry: RunRegistry;
	/** What a session allowed for good: the `tool:effect` keys that no longer ask. */
	sessionApprovals: Map<string, Set<string>>;
	/** The home directory agent route and restore read and write under. Default: `os.homedir()`. */
	home?: string;
	logger?: (message: string) => void;
	/** True when the UI runs in demo mode with a built-in mock model; onboarding never shows then. */
	demo?: boolean;
	/** The projects this UI knows and the active one among them. */
	projects?: Projects;
	/** The gateway the UI proxies to, and the in-process one it may start from the project's gateway.json. */
	gateway?: GatewayControl;
}
