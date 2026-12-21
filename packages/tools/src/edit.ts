import { readFile, writeFile } from "node:fs/promises";
import type { AgentTool } from "@anvil/agent-core";
import { arr, obj, str } from "@anvil/schema";
import { errorMessage, errorResult, textResult } from "./result.ts";
import { splitBom } from "./text.ts";
import {
	applyEditsToNormalizedContent,
	generateEditDiff,
	normalizeToLF,
} from "./vendor/edit-diff.ts";
import { withFileMutationQueue } from "./vendor/file-mutation-queue.ts";
import type { Workspace } from "./workspace.ts";

const parameters = obj({
	path: str({ description: "File to edit, relative to the workspace root or absolute inside it." }),
	edits: arr(obj({ oldText: str(), newText: str() }), {
		minItems: 1,
		description: "Exact-text replacements, each matched against the original file and each unique in it.",
	}),
});

export interface EditDetails {
	path: string;
	diff: string;
	patch: string;
	firstChangedLine?: number;
}

export function createEditTool(workspace: Workspace): AgentTool<typeof parameters, EditDetails> {
	return {
		name: "edit",
		label: "Edit",
		description:
			"Replace exact text in a file inside the workspace. Every oldText must appear exactly once; read the file first.",
		parameters,
		async execute(_toolCallId, params) {
			try {
				const absolutePath = workspace.assertInside(params.path);
				const shown = workspace.relative(absolutePath);
				return await withFileMutationQueue(absolutePath, async () => {
					const { bom, text } = splitBom(await readFile(absolutePath, "utf-8"));
					const usesCrlf = text.includes("\r\n");
					const { baseContent, newContent, replacements } = applyEditsToNormalizedContent(
						normalizeToLF(text),
						params.edits,
						shown,
					);
					const { diff, patch, firstChangedLine } = generateEditDiff(shown, baseContent, newContent, replacements);
					await writeFile(absolutePath, bom + (usesCrlf ? newContent.replaceAll("\n", "\r\n") : newContent), "utf-8");
					return textResult(`Edited ${shown} (${params.edits.length} edit(s)).\n${diff}`, {
						path: shown,
						diff,
						patch,
						firstChangedLine,
					});
				});
			} catch (error) {
				return errorResult(`Could not edit ${params.path}: ${errorMessage(error)}`, {
					path: params.path,
					diff: "",
					patch: "",
				});
			}
		},
	};
}
