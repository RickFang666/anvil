import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface InitResult {
	/** Files `anvil init` wrote. */
	created: string[];
	/** Files that were already there and were left alone. */
	skipped: string[];
}

const STARTER_CONFIG = `{
	"model": "mock-anthropic",
	"permission": "auto-edit",
	"memory": true,
	"skills": true
}
`;

const STARTER_GITIGNORE = `sessions/
jobs/
schedule-state.json
gateway.json
gateway-usage.jsonl
gateway-tokens.json
`;

const STARTER_AGENTS = `# Project instructions

Tell an agent how to work in this repository: the commands to run, the conventions to follow, and
the paths it must not touch. Anvil replays this file into every run's system prompt.
`;

/** Write the starter files of a project. Nothing that already exists is overwritten. */
export async function initProject(cwd: string): Promise<InitResult> {
	const created: string[] = [];
	const skipped: string[] = [];
	const write = async (file: string, content: string): Promise<void> => {
		if (existsSync(file)) {
			skipped.push(file);
			return;
		}
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, content, "utf-8");
		created.push(file);
	};
	await write(join(cwd, ".anvil", "config.json"), STARTER_CONFIG);
	await write(join(cwd, ".anvil", ".gitignore"), STARTER_GITIGNORE);
	await write(join(cwd, "AGENTS.md"), STARTER_AGENTS);
	return { created, skipped };
}
