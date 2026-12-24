import { readFile, stat } from "node:fs/promises";
import type { AgentTool } from "@anvil/agent-core";
import { int, obj, opt, str } from "@anvil/schema";
import type { WorkspaceHost } from "./host.ts";
import { errorMessage, errorResult, textResult } from "./result.ts";
import { splitBom } from "./text.ts";
import { truncateHead } from "./vendor/truncate.ts";
import type { Workspace } from "./workspace.ts";

const parameters = obj({
	path: str({ description: "File to read, relative to the workspace root or absolute inside it." }),
	offset: opt(int({ minimum: 1, description: "1-based line number to start reading from." })),
	limit: opt(int({ minimum: 1, description: "Maximum number of lines to return." })),
});

export interface ReadDetails {
	path: string;
	totalLines: number;
	returnedLines: number;
	truncated: boolean;
}

export function createReadTool(
	workspace: Workspace,
	host?: WorkspaceHost,
): AgentTool<typeof parameters, ReadDetails> {
	return {
		name: "read",
		label: "Read",
		description: "Read a UTF-8 text file inside the workspace. Returns numbered lines.",
		parameters,
		async execute(_toolCallId, params) {
			try {
				const absolutePath = workspace.assertInside(params.path);
				const shown = workspace.relative(absolutePath);
				let text: string;
				if (host?.readText !== undefined) {
					text = await host.readText(absolutePath);
				} else {
					const stats = await stat(absolutePath);
					if (stats.isDirectory()) {
						return errorResult(`${shown} is a directory, not a file.`, {
							path: shown,
							totalLines: 0,
							returnedLines: 0,
							truncated: false,
						});
					}
					text = await readFile(absolutePath, "utf-8");
				}
				const lines = splitBom(text).text.split(/\r?\n/);
				if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
				const start = (params.offset ?? 1) - 1;
				const end = params.limit === undefined ? lines.length : start + params.limit;
				const selected = lines.slice(start, end);
				const numbered = selected.map((line, index) => `${start + index + 1}: ${line}`).join("\n");
				const truncated = truncateHead(numbered);
				const body = truncated.truncated
					? `${truncated.content}\n[truncated: ${truncated.outputLines} of ${lines.length} lines shown; continue with offset]`
					: truncated.content;
				return textResult(body, {
					path: shown,
					totalLines: lines.length,
					returnedLines: selected.length,
					truncated: truncated.truncated,
				});
			} catch (error) {
				return errorResult(`Could not read ${params.path}: ${errorMessage(error)}`, {
					path: params.path,
					totalLines: 0,
					returnedLines: 0,
					truncated: false,
				});
			}
		},
	};
}
