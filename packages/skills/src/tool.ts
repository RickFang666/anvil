import type { AgentTool } from "@anvil-agent/agent-core";
import { obj, str } from "@anvil-agent/schema";
import { errorResult, textResult } from "@anvil-agent/tools";
import type { Skill } from "./skills.ts";

const parameters = obj({
	name: str({ description: "Skill name exactly as listed in the system prompt." }),
});

export interface SkillDetails {
	name: string;
	file?: string;
}

export function createSkillTool(skills: readonly Skill[]): AgentTool<typeof parameters, SkillDetails> {
	const byName = new Map(skills.map((skill) => [skill.name.toLowerCase(), skill]));
	return {
		name: "skill",
		label: "Load skill",
		description:
			"Load the full instructions of a skill by name. Call it before doing the work the skill covers.",
		parameters,
		async execute(_toolCallId, params) {
			const skill = byName.get(params.name.trim().toLowerCase());
			if (skill === undefined) {
				const available = [...byName.values()].map((entry) => entry.name).join(", ");
				return errorResult(
					`Unknown skill "${params.name}". Available: ${available === "" ? "(none)" : available}`,
					{ name: params.name },
				);
			}
			return textResult(
				`${skill.body}\n\nSkill directory: ${skill.dir}. Read the files it bundles with the read tool.`,
				{ name: skill.name, file: skill.file },
			);
		},
	};
}
