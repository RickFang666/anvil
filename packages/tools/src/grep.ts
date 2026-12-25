import { readFile, stat } from "node:fs/promises";
import type { AgentTool } from "@anvil-agent/agent-core";
import { bool, int, obj, opt, str } from "@anvil-agent/schema";
import { createGlobMatcher } from "./glob.ts";
import { errorMessage, errorResult, textResult } from "./result.ts";
import { truncateLine } from "./vendor/truncate.ts";
import { walkFiles } from "./walk.ts";
import type { Workspace } from "./workspace.ts";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 2000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8000;

const parameters = obj({
	pattern: str({ description: "JavaScript regular expression to look for." }),
	path: opt(str({ description: "File or directory to search. Default: the workspace root." })),
	glob: opt(str({ description: "Only search files whose path matches this glob, e.g. `**/*.ts`." })),
	ignoreCase: opt(bool({ description: "Match without regard to case." })),
	limit: opt(int({ minimum: 1, maximum: MAX_LIMIT, description: `Maximum number of matching lines. Default: ${DEFAULT_LIMIT}.` })),
});

export interface GrepMatch {
	path: string;
	line: number;
	text: string;
}

export interface GrepDetails {
	pattern: string;
	path: string;
	matches: GrepMatch[];
	/** How many files held at least one match. */
	files: number;
	truncated: boolean;
}

export function createGrepTool(workspace: Workspace): AgentTool<typeof parameters, GrepDetails> {
	return {
		name: "grep",
		label: "Grep",
		description:
			"Search file contents in the workspace with a regular expression. Returns `path:line: text` for every matching line. " +
			"Binary files, files over 2 MB, and .git, node_modules and build output are skipped.",
		parameters,
		async execute(_toolCallId, params, signal) {
			const shown = params.path ?? ".";
			let regex: RegExp;
			try {
				regex = new RegExp(params.pattern, params.ignoreCase === true ? "i" : "");
			} catch (error) {
				return errorResult(`Invalid regular expression ${params.pattern}: ${errorMessage(error)}`, {
					pattern: params.pattern,
					path: shown,
					matches: [],
					files: 0,
					truncated: false,
				});
			}

			try {
				const target = workspace.assertInside(shown);
				const stats = await stat(target);
				const limit = params.limit ?? DEFAULT_LIMIT;
				const filter = params.glob === undefined ? undefined : createGlobMatcher(params.glob);
				const matches: GrepMatch[] = [];
				const files = new Set<string>();
				let truncated = false;

				const search = async (file: string): Promise<boolean> => {
					const relativePath = workspace.relative(file);
					if (filter !== undefined && !filter(relativePath)) return false;
					const content = await readFile(file);
					if (content.byteLength > MAX_FILE_BYTES) return false;
					if (content.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return false;
					const lines = content.toString("utf-8").split(/\r?\n/);
					for (const [index, line] of lines.entries()) {
						if (!regex.test(line)) continue;
						if (matches.length === limit) return true;
						matches.push({ path: relativePath, line: index + 1, text: truncateLine(line).text });
						files.add(relativePath);
					}
					return false;
				};

				if (stats.isDirectory()) {
					for await (const file of walkFiles(target, { signal })) {
						if (await search(file)) {
							truncated = true;
							break;
						}
					}
				} else if (await search(target)) {
					truncated = true;
				}

				const details: GrepDetails = {
					pattern: params.pattern,
					path: workspace.relative(target),
					matches,
					files: files.size,
					truncated,
				};
				if (matches.length === 0) {
					return textResult(`No match for /${params.pattern}/ in ${details.path}.`, details);
				}
				const note = truncated ? `\n[truncated at ${limit} matching lines; narrow the pattern or raise limit]` : "";
				const body = matches.map((match) => `${match.path}:${match.line}: ${match.text}`).join("\n");
				return textResult(`${matches.length} match(es) in ${files.size} file(s):\n${body}${note}`, details);
			} catch (error) {
				return errorResult(`Could not search ${shown}: ${errorMessage(error)}`, {
					pattern: params.pattern,
					path: shown,
					matches: [],
					files: 0,
					truncated: false,
				});
			}
		},
	};
}
