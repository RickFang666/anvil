/**
 * A host that owns the workspace instead of this process: an editor reached over ACP reads its open
 * buffers, applies the writes and runs the command in its own terminal. Every part is optional and
 * a tool falls back to the local filesystem or shell for the parts a host does not take over.
 */
export interface WorkspaceHost {
	/** The whole file as UTF-8 text, or a throw when the host cannot read it. */
	readText?(absolutePath: string): Promise<string>;
	/** The whole file as bytes, for an image the model has to see. */
	readBytes?(absolutePath: string): Promise<Uint8Array>;
	/** Replace the file with UTF-8 text, creating it when it does not exist. */
	writeText?(absolutePath: string, content: string): Promise<void>;
	/** Run a shell command to completion, or until it is killed. */
	run?(request: HostCommand): Promise<HostCommandResult>;
}

export interface HostCommand {
	command: string;
	cwd: string;
	timeoutMs: number;
	signal?: AbortSignal;
}

export interface HostCommandResult {
	/** The host's combined output; a host with one stream leaves stderr empty. */
	stdout: string;
	stderr: string;
	exitCode: number | null;
	signal: string | null;
	timedOut: boolean;
}
