import { stat } from "node:fs/promises";
import { posix } from "node:path";
import type { AgentTool } from "@anvil-agent/agent-core";
import { int, obj, opt, str } from "@anvil-agent/schema";
import { errorMessage, errorResult, textResult } from "./result.ts";
import { walkFiles } from "./walk.ts";
import type { Workspace } from "./workspace.ts";

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 5000;

const parameters = obj({
	pattern: str({
		description:
			"Glob pattern: `*` and `?` stay inside one path segment, `**` crosses segments, `{a,b}` and `[abc]` are alternation and a character class. A pattern without `/` matches a file name at any depth.",
	}),
	path: opt(str({ description: "Directory to search, relative to the workspace root. Default: the root." })),
	limit: opt(int({ minimum: 1, maximum: MAX_LIMIT, description: `Maximum number of paths. Default: ${DEFAULT_LIMIT}.` })),
});

export interface GlobDetails {
	pattern: string;
	path: string;
	matches: string[];
	truncated: boolean;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compile(pattern: string): string {
	let source = "";
	for (let index = 0; index < pattern.length; index++) {
		const char = pattern[index];
		if (char === "*") {
			if (pattern[index + 1] !== "*") {
				source += "[^/]*";
				continue;
			}
			index++;
			if (pattern[index + 1] === "/") {
				index++;
				source += "(?:[^/]+/)*";
			} else {
				source += ".*";
			}
			continue;
		}
		if (char === "?") {
			source += "[^/]";
			continue;
		}
		if (char === "[") {
			const end = pattern.indexOf("]", index + 1);
			if (end === -1) {
				source += "\\[";
				continue;
			}
			const body = pattern.slice(index + 1, end);
			source += `[${body.startsWith("!") ? `^${body.slice(1)}` : body}]`;
			index = end;
			continue;
		}
		if (char === "{") {
			const end = pattern.indexOf("}", index + 1);
			if (end === -1) {
				source += "\\{";
				continue;
			}
			source += `(?:${pattern
				.slice(index + 1, end)
				.split(",")
				.map(compile)
				.join("|")})`;
			index = end;
			continue;
		}
		source += escapeRegExp(char);
	}
	return source;
}

/**
 * A predicate for one glob pattern. A pattern without `/` is matched against the file name at any
 * depth; a pattern with `/` is matched against the whole path relative to the search root.
 */
export function createGlobMatcher(pattern: string): (path: string) => boolean {
	const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
	const regex = new RegExp(`^${compile(normalized)}$`);
	const byName = !normalized.includes("/");
	return (path) => {
		const candidate = path.replaceAll("\\", "/");
		return regex.test(byName ? posix.basename(candidate) : candidate);
	};
}

export function createGlobTool(workspace: Workspace): AgentTool<typeof parameters, GlobDetails> {
	return {
		name: "glob",
		label: "Glob",
		description:
			"Find files in the workspace by glob pattern, e.g. `**/*.ts`, `src/**/test_*.py` or `*.json`. " +
			"Returns paths relative to the workspace root, sorted, and never descends into .git, node_modules or build output.",
		parameters,
		async execute(_toolCallId, params, signal) {
			const shown = params.path ?? ".";
			try {
				const base = workspace.assertInside(shown);
				const stats = await stat(base);
				if (!stats.isDirectory()) {
					return errorResult(`${workspace.relative(base)} is a file; glob needs a directory to search.`, {
						pattern: params.pattern,
						path: workspace.relative(base),
						matches: [],
						truncated: false,
					});
				}
				const limit = params.limit ?? DEFAULT_LIMIT;
				const matches = createGlobMatcher(params.pattern);
				const found: string[] = [];
				let truncated = false;
				for await (const file of walkFiles(base, { signal })) {
					const relativePath = workspace.relative(file);
					if (!matches(relativePath)) continue;
					if (found.length === limit) {
						truncated = true;
						break;
					}
					found.push(relativePath);
				}
				found.sort();
				const details: GlobDetails = {
					pattern: params.pattern,
					path: workspace.relative(base),
					matches: found,
					truncated,
				};
				if (found.length === 0) {
					return textResult(`No file matches ${params.pattern} under ${details.path}.`, details);
				}
				const note = truncated ? `\n[truncated at ${limit} paths; narrow the pattern or raise limit]` : "";
				return textResult(`${found.length} file(s):\n${found.join("\n")}${note}`, details);
			} catch (error) {
				return errorResult(`Could not search ${shown}: ${errorMessage(error)}`, {
					pattern: params.pattern,
					path: shown,
					matches: [],
					truncated: false,
				});
			}
		},
	};
}
