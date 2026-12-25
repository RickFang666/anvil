import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentTool } from "@anvil-agent/agent-core";
import { obj, str } from "@anvil-agent/schema";
import type { WorkspaceHost } from "./host.ts";
import { errorMessage, errorResult, textResult } from "./result.ts";
import { withFileMutationQueue } from "./vendor/file-mutation-queue.ts";
import { pathExists } from "./vendor/path-utils.ts";
import type { Workspace } from "./workspace.ts";

const parameters = obj({
	path: str({ description: "File to create or overwrite, relative to the workspace root or absolute inside it." }),
	content: str({ description: "Full UTF-8 text content of the file." }),
});

export interface WriteDetails {
	path: string;
	bytes: number;
	created: boolean;
}

export function createWriteTool(
	workspace: Workspace,
	host?: WorkspaceHost,
): AgentTool<typeof parameters, WriteDetails> {
	return {
		name: "write",
		label: "Write",
		description: "Create or overwrite a UTF-8 text file inside the workspace.",
		parameters,
		async execute(_toolCallId, params) {
			try {
				const absolutePath = workspace.assertInside(params.path);
				const shown = workspace.relative(absolutePath);
				return await withFileMutationQueue(absolutePath, async () => {
					const created = !(await pathExists(absolutePath));
					if (host?.writeText !== undefined) {
						await host.writeText(absolutePath, params.content);
					} else {
						await mkdir(dirname(absolutePath), { recursive: true });
						await writeFile(absolutePath, params.content, "utf-8");
					}
					const bytes = Buffer.byteLength(params.content, "utf-8");
					return textResult(`${created ? "Created" : "Overwrote"} ${shown} (${bytes} bytes).`, {
						path: shown,
						bytes,
						created,
					});
				});
			} catch (error) {
				return errorResult(`Could not write ${params.path}: ${errorMessage(error)}`, {
					path: params.path,
					bytes: 0,
					created: false,
				});
			}
		},
	};
}
