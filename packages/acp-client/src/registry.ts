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
	/**
	 * The CLI a person installs and signs in to, when it is not the ACP command itself (`claude` and
	 * `codex` start an adapter). Default: the ACP command, or the name for the original presets.
	 */
	cli?: string;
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
	// The presets below follow the launch specs of Orca (src/main/<agent>/*-acp-launch-spec.ts and
	// src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts): the exact ACP
	// command, arguments and environment each CLI needs, plus how to install and sign in to it.
	{
		name: "qwen",
		title: "Qwen Code",
		cli: "qwen",
		agent: {
			command: "qwen",
			args: ["--acp"],
			description: "Alibaba's Qwen Code CLI in ACP mode, in a worktree of its own",
		},
		install:
			"curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash",
		signIn: "run `qwen` and use /auth to connect a provider, or set an API key such as OPENAI_API_KEY",
		signInCommand: { command: "qwen", args: [] },
		docs: "https://github.com/QwenLM/qwen-code",
	},
	{
		name: "kimi",
		title: "Kimi CLI",
		cli: "kimi",
		agent: {
			command: "kimi",
			args: ["acp"],
			env: { KIMI_CODE_NO_AUTO_UPDATE: "1" },
			description: "Moonshot's Kimi CLI, speaking ACP on stdio, in a worktree of its own",
		},
		install: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
		signIn: "run `kimi login`",
		signInCommand: { command: "kimi", args: ["login"] },
		docs: "https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html",
	},
	{
		name: "cursor",
		title: "Cursor",
		cli: "cursor-agent",
		agent: {
			command: "cursor-agent",
			args: ["--disable-auto-update", "acp"],
			description: "Cursor's cursor-agent in ACP mode, in a worktree of its own",
		},
		install: "curl https://cursor.com/install -fsS | bash",
		signIn: "run `cursor-agent login`",
		signInCommand: { command: "cursor-agent", args: ["login"] },
		docs: "https://cursor.com/cli",
	},
	{
		name: "cline",
		title: "Cline",
		cli: "cline",
		agent: {
			command: "cline",
			args: ["--acp"],
			env: { CLINE_SESSION_BACKEND_MODE: "local" },
			description: "Cline in ACP mode, in a worktree of its own",
		},
		install: "npm install -g cline",
		installCommand: { command: "npm", args: ["install", "-g", "cline"] },
		signIn: "run `cline auth`",
		signInCommand: { command: "cline", args: ["auth"] },
		docs: "https://docs.cline.bot/cline-cli/overview",
	},
	{
		name: "hermes",
		title: "Hermes Agent",
		cli: "hermes",
		agent: {
			command: "hermes",
			args: ["acp"],
			description: "Nous Research's Hermes Agent, speaking ACP on stdio, in a worktree of its own",
		},
		install: "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
		signIn: "run `hermes model` to pick a provider and sign in",
		signInCommand: { command: "hermes", args: ["model"] },
		docs: "https://hermes-agent.nousresearch.com/docs/",
	},
	{
		name: "kiro",
		title: "Kiro CLI",
		cli: "kiro-cli",
		agent: {
			command: "kiro-cli",
			args: ["acp", "--agent-engine", "v3", "--auth-method", "cli"],
			description: "Kiro CLI in ACP mode, in a worktree of its own",
		},
		install: "curl -fsSL https://cli.kiro.dev/install | bash",
		signIn: "run `kiro-cli login`",
		signInCommand: { command: "kiro-cli", args: ["login"] },
		docs: "https://kiro.dev/docs/cli/",
	},
	{
		name: "auggie",
		title: "Auggie",
		cli: "auggie",
		agent: {
			command: "auggie",
			args: ["--acp"],
			description: "Augment Code's Auggie in ACP mode, in a worktree of its own",
		},
		install: "npm install -g @augmentcode/auggie",
		installCommand: { command: "npm", args: ["install", "-g", "@augmentcode/auggie"] },
		signIn: "run `auggie auth login --headless`",
		signInCommand: { command: "auggie", args: ["auth", "login", "--headless"] },
		docs: "https://docs.augmentcode.com/cli/overview",
	},
	{
		name: "kilo",
		title: "Kilo Code",
		cli: "kilo",
		agent: {
			command: "kilo",
			args: ["acp"],
			env: { KILO_ENABLE_QUESTION_TOOL: "false" },
			description: "Kilo Code's CLI, speaking ACP on stdio, in a worktree of its own",
		},
		install: "curl -fsSL https://kilo.ai/cli/install | bash",
		signIn: "run `kilo auth login`",
		signInCommand: { command: "kilo", args: ["auth", "login"] },
		docs: "https://kilo.ai/docs/cli",
	},
	{
		name: "droid",
		title: "Droid",
		cli: "droid",
		agent: {
			command: "droid",
			args: ["exec", "--output-format", "acp"],
			env: { DROID_DISABLE_AUTO_UPDATE: "true", FACTORY_DROID_AUTO_UPDATE_ENABLED: "false" },
			description: "Factory's Droid in ACP mode, in a worktree of its own",
		},
		install: "curl -fsSL https://app.factory.ai/cli | sh",
		signIn: "run `droid` and use /login",
		signInCommand: { command: "droid", args: [] },
		docs: "https://docs.factory.ai/cli/getting-started/quickstart",
	},
	{
		name: "codebuddy",
		title: "CodeBuddy Code",
		cli: "codebuddy",
		agent: {
			command: "codebuddy",
			args: ["--acp"],
			description: "Tencent's CodeBuddy Code in ACP mode, in a worktree of its own",
		},
		install: "npm install -g @tencent-ai/codebuddy-code",
		installCommand: { command: "npm", args: ["install", "-g", "@tencent-ai/codebuddy-code"] },
		signIn: "run `codebuddy` and use /login",
		signInCommand: { command: "codebuddy", args: [] },
		docs: "https://www.codebuddy.ai/cli",
	},
	{
		name: "dsh",
		title: "DeepSeek Harness",
		cli: "dsh",
		agent: {
			command: "dsh",
			args: ["--profile", "acp"],
			description: "DeepSeek Harness in ACP mode, in a worktree of its own",
		},
		install: "npm install -g @deepseek-ai/dsh",
		installCommand: { command: "npm", args: ["install", "-g", "@deepseek-ai/dsh"] },
		signIn: "run `dsh web` to sign in, or set DEEPSEEK_API_KEY",
		signInCommand: { command: "dsh", args: ["web"] },
		docs: "https://deepseek-harness.github.io/deepseek-harness/",
	},
	{
		name: "devin",
		title: "Devin CLI",
		cli: "devin",
		agent: {
			command: "devin",
			args: ["acp", "--process-model", "in-process"],
			description: "Cognition's Devin CLI in ACP mode, in a worktree of its own",
		},
		install: "curl -fsSL https://cli.devin.ai/install.sh | bash",
		signIn: "run `devin auth login`",
		signInCommand: { command: "devin", args: ["auth", "login"] },
		docs: "https://devin.ai/cli",
	},
];

/** The preset with this name, or undefined when no preset has it. */
export function outsideAgentPreset(name: string): OutsideAgentPreset | undefined {
	return OUTSIDE_AGENT_PRESETS.find((preset) => preset.name === name);
}
