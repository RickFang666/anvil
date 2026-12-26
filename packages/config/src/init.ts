import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	accountsFromDiscovered,
	discoverProviders,
	importDiscoveredAccounts,
	type DiscoveredAccount,
	type DiscoveredProvider,
} from "./discover.ts";

export interface InitResult {
	/** Files `anvil init` wrote. */
	created: string[];
	/** Files that were already there and were left alone. */
	skipped: string[];
	/** Providers local discovery found, when discovery ran. */
	discovered?: DiscoveredProvider[];
	/** Accounts discovery imported into `.anvil/gateway.json`. */
	imported?: string[];
	/** The gateway file discovery wrote, when it found accounts to import. */
	gatewayFile?: string;
	/** The model `.anvil/config.json` names, when discovery wrote one. */
	model?: string;
}

export interface InitOptions {
	/**
	 * Discover local providers (cc-switch, Claude Code, Codex, Gemini CLI, OpenCode and the
	 * environment) and import what it finds into `.anvil/gateway.json`, naming the first
	 * discovered model in `.anvil/config.json`. Default: off, so the starter files stay as they are.
	 */
	discover?: boolean;
	/** Home directory discovery reads. Default: the user's own. */
	home?: string;
	/** Environment discovery reads. Default: `process.env`. */
	env?: Record<string, string | undefined>;
	/** cc-switch database file discovery reads. Default: `<home>/.cc-switch/cc-switch.db`. */
	ccSwitchDb?: string;
	/**
	 * When `.anvil/config.json` already exists, replace its model with the discovered one. Other
	 * settings are kept. `anvil init --discover` sets this; a plain `anvil init` leaves an existing
	 * config alone even when it still names `mock-anthropic`.
	 */
	adoptModel?: boolean;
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
checkpoints/
worktrees/
gateway.json
gateway-usage.jsonl
gateway-tokens.json
devices.json
`;

const STARTER_AGENTS = `# Project instructions

Tell an agent how to work in this repository: the commands to run, the conventions to follow, and
the paths it must not touch. Anvil replays this file into every run's system prompt.
`;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Write the starter files of a project. Nothing that already exists is overwritten. */
export async function initProject(cwd: string, options: InitOptions = {}): Promise<InitResult> {
	const created: string[] = [];
	const skipped: string[] = [];
	const write = async (file: string, content: string): Promise<boolean> => {
		if (existsSync(file)) {
			skipped.push(file);
			return false;
		}
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, content, "utf-8");
		created.push(file);
		return true;
	};

	let discovered: DiscoveredProvider[] | undefined;
	let accounts: DiscoveredAccount[] = [];
	if (options.discover === true) {
		discovered = await discoverProviders({
			...(options.home === undefined ? {} : { home: options.home }),
			...(options.env === undefined ? {} : { env: options.env }),
			...(options.ccSwitchDb === undefined ? {} : { ccSwitchDb: options.ccSwitchDb }),
		});
		accounts = accountsFromDiscovered(discovered);
	}
	// The first account's first model is the first discovered provider's default model (or its first model).
	const model = accounts[0]?.models[0];

	const configFile = join(cwd, ".anvil", "config.json");
	const wroteConfig = await write(configFile, model === undefined ? STARTER_CONFIG : STARTER_CONFIG.replace('"mock-anthropic"', JSON.stringify(model)));
	let modelWritten = wroteConfig && model !== undefined;
	if (!wroteConfig && options.adoptModel === true && model !== undefined) {
		// `--discover` on an existing project switches its model to what discovery found; other settings stay.
		try {
			const text = await readFile(configFile, "utf-8");
			const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
			if (isRecord(parsed)) {
				if (parsed.model !== model) {
					await writeFile(configFile, `${JSON.stringify({ ...parsed, model }, null, "\t")}\n`, "utf-8");
				}
				modelWritten = true;
			}
		} catch {
			// A config file that is not JSON is left alone; init never overwrites what it cannot read.
		}
	}
	await write(join(cwd, ".anvil", ".gitignore"), STARTER_GITIGNORE);
	await write(join(cwd, "AGENTS.md"), STARTER_AGENTS);

	const result: InitResult = { created, skipped };
	if (discovered !== undefined) result.discovered = discovered;
	if (options.discover === true && accounts.length > 0) {
		const imported = await importDiscoveredAccounts(cwd, accounts);
		result.imported = imported.accountIds;
		result.gatewayFile = imported.file;
		if (imported.created && !created.includes(imported.file)) created.push(imported.file);
	}
	if (modelWritten && model !== undefined) result.model = model;
	return result;
}
