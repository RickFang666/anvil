/**
 * The agents Anvil knows how to start. A preset says which command speaks ACP on stdio, how to
 * install it and how to sign in to it; `anvil agents add` writes one into a project's configuration,
 * `anvil agents install` and `anvil agents login` run the commands it carries, and
 * `anvil agents check` proves that the agent answers a handshake.
 */

import type { OutsideAgentConfig } from "./agents.ts";

export interface OutsideAgentPreset {
	/** The name a delegation uses, and the one `anvil agents add` writes unless told otherwise. */
	name: string;
	title: string;
	agent: OutsideAgentConfig;
	/** How to install the agent; shown when a check cannot start it. */
	install: string;
	/** The same install as a command to run, when one command is all it takes. */
	installCommand?: { command: string; args: string[] };
	/** How to sign in to it; shown the same way. */
	signIn: string;
	/** The same sign-in as a command to run, when one command is all it takes. */
	signInCommand?: { command: string; args: string[] };
	docs: string;
}

export const OUTSIDE_AGENT_PRESETS: readonly OutsideAgentPreset[] = [
	{
		name: "claude",
		title: "Claude Code",
		agent: {
			command: "claude-agent-acp",
			description: "Anthropic's Claude Code, through the ACP adapter, in a worktree of its own",
		},
		install: "npm install -g @agentclientprotocol/claude-agent-acp",
		installCommand: { command: "npm", args: ["install", "-g", "@agentclientprotocol/claude-agent-acp"] },
		signIn: "sign in with `claude`, or set ANTHROPIC_API_KEY",
		signInCommand: { command: "claude", args: [] },
		docs: "https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp",
	},
	{
		name: "codex",
		title: "Codex CLI",
		agent: {
			command: "codex-acp",
			description: "OpenAI's Codex CLI, through the ACP adapter, in a worktree of its own",
		},
		install: "npm install -g @agentclientprotocol/codex-acp",
		installCommand: { command: "npm", args: ["install", "-g", "@agentclientprotocol/codex-acp"] },
		signIn: "run `codex login`, or set OPENAI_API_KEY",
		signInCommand: { command: "codex", args: ["login"] },
		docs: "https://www.npmjs.com/package/@agentclientprotocol/codex-acp",
	},
	{
		name: "copilot",
		title: "GitHub Copilot CLI",
		agent: {
			command: "copilot",
			args: ["--acp"],
			description: "GitHub Copilot CLI in ACP mode, in a worktree of its own",
		},
		install: "npm install -g @github/copilot",
		installCommand: { command: "npm", args: ["install", "-g", "@github/copilot"] },
		signIn: "run `copilot` once and sign in with GitHub",
		signInCommand: { command: "copilot", args: [] },
		docs: "https://github.blog/changelog/2026-01-28-acp-support-in-copilot-cli-is-now-in-public-preview/",
	},
	{
		name: "gemini",
		title: "Gemini CLI",
		agent: {
			command: "gemini",
			args: ["--acp"],
			description: "Google's Gemini CLI in ACP mode, in a worktree of its own",
		},
		install: "npm install -g @google/gemini-cli",
		installCommand: { command: "npm", args: ["install", "-g", "@google/gemini-cli"] },
		signIn: "run `gemini` once and sign in, or set GEMINI_API_KEY",
		signInCommand: { command: "gemini", args: [] },
		docs: "https://geminicli.com/docs/cli/acp-mode/",
	},
	{
		name: "goose",
		title: "Goose",
		agent: {
			command: "goose",
			args: ["acp"],
			description: "Block's Goose, speaking ACP on stdio, in a worktree of its own",
		},
		install: "install Goose from https://block.github.io/goose/docs/getting-started/installation/",
		signIn: "run `goose configure`",
		signInCommand: { command: "goose", args: ["configure"] },
		docs: "https://block.github.io/goose/docs/",
	},
	{
		name: "opencode",
		title: "OpenCode",
		agent: {
			command: "opencode",
			args: ["acp"],
			description: "OpenCode's own ACP server, in a worktree of its own",
		},
		install: "npm install -g @opencode/cli",
		installCommand: { command: "npm", args: ["install", "-g", "@opencode/cli"] },
		signIn: "run `opencode auth login`",
		signInCommand: { command: "opencode", args: ["auth", "login"] },
		docs: "https://opencode.ai/docs/cli/commands/",
	},
];

/** The preset with this name, or undefined when no preset has it. */
export function outsideAgentPreset(name: string): OutsideAgentPreset | undefined {
	return OUTSIDE_AGENT_PRESETS.find((preset) => preset.name === name);
}
