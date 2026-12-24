/**
 * Outside agents: the programs a delegation can hand a worktree to. Each one speaks ACP on stdio,
 * so all configuration says is how to start it and what it is good at.
 */

export interface OutsideAgentConfig {
	/** The program to start. It has to speak ACP on stdio. */
	command: string;
	args?: string[];
	/** Environment variables added to the ones this process already has. */
	env?: Record<string, string>;
	/** What the agent is good at; the delegate tool shows it to the model. */
	description?: string;
}

const AGENT_FIELDS = ["command", "args", "env", "description"];

/** One `agents` setting into outside agents, or an error that says what is wrong with it. */
export function parseOutsideAgents(value: unknown): Record<string, OutsideAgentConfig> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("an object that maps an agent name to the command that starts it");
	}
	const agents: Record<string, OutsideAgentConfig> = {};
	for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
		const at = `agent "${name}"`;
		if (name.trim() === "") throw new Error("agent names must not be blank");
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
			throw new Error(`${at} must be an object`);
		}
		const record = entry as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			if (!AGENT_FIELDS.includes(key)) throw new Error(`${at} has an unknown field "${key}"`);
		}
		if (typeof record.command !== "string" || record.command.trim() === "") {
			throw new Error(`${at}: "command" must be a program to start`);
		}
		const agent: OutsideAgentConfig = { command: record.command };
		if (record.args !== undefined) {
			if (!Array.isArray(record.args) || record.args.some((arg) => typeof arg !== "string")) {
				throw new Error(`${at}: "args" must be a list of strings`);
			}
			agent.args = [...(record.args as string[])];
		}
		if (record.env !== undefined) {
			if (typeof record.env !== "object" || record.env === null || Array.isArray(record.env)) {
				throw new Error(`${at}: "env" must be an object of variable names and values`);
			}
			const env: Record<string, string> = {};
			for (const [variable, contents] of Object.entries(record.env as Record<string, unknown>)) {
				if (typeof contents !== "string") throw new Error(`${at}: "env.${variable}" must be a string`);
				env[variable] = contents;
			}
			agent.env = env;
		}
		if (record.description !== undefined) {
			if (typeof record.description !== "string") throw new Error(`${at}: "description" must be a string`);
			agent.description = record.description;
		}
		agents[name] = agent;
	}
	return agents;
}
