/**
 * `anvil discover`: list the model providers already configured on this machine (cc-switch,
 * Claude Code, Codex, Gemini CLI, OpenCode, environment) and optionally import them into
 * `.anvil/gateway.json`. Keys are never printed: human output says "set", JSON says `hasKey`.
 */

import { resolve } from "node:path";
import {
	accountsFromDiscovered,
	discoverProviders,
	importDiscoveredAccounts,
	type DiscoveredAccount,
	type DiscoveredProvider,
} from "@anvil-agent/config";

/** A discovered provider as API and JSON output may carry it: the key itself is left out. */
export type PublicDiscoveredProvider = Omit<DiscoveredProvider, "apiKey"> & { hasKey: boolean };

/** A gateway account as API and JSON output may carry it: the key itself is left out. */
export type PublicDiscoveredAccount = Omit<DiscoveredAccount, "apiKey"> & { hasKey: boolean };

/** Strip the secret from a provider; `hasKey` says whether one is there. */
export function publicProvider(provider: DiscoveredProvider): PublicDiscoveredProvider {
	const { apiKey, ...rest } = provider;
	return { ...rest, hasKey: apiKey.length > 0 };
}

/** Strip the secret from an account; `hasKey` says whether one is there. */
export function publicAccount(account: DiscoveredAccount): PublicDiscoveredAccount {
	const { apiKey, ...rest } = account;
	return { ...rest, hasKey: apiKey.length > 0 };
}

interface Row {
	id: string;
	label: string;
	source: string;
	protocol: string;
	baseUrl: string;
	models: string;
	key: string;
	current: string;
}

const COLUMNS: { title: string; key: keyof Row; width: number }[] = [
	{ title: "id", key: "id", width: 34 },
	{ title: "label", key: "label", width: 64 },
	{ title: "source", key: "source", width: 11 },
	{ title: "protocol", key: "protocol", width: 26 },
	{ title: "baseUrl", key: "baseUrl", width: 56 },
	{ title: "models", key: "models", width: 60 },
	{ title: "key", key: "key", width: 5 },
	{ title: "current", key: "current", width: 7 },
];

function cell(value: string, width: number): string {
	const text = value.length > width ? `${value.slice(0, width - 1)}…` : value;
	return text.padEnd(width, " ");
}

/** Model ids for a table cell: all of them when they fit, else as many as fit plus "+N more". */
function modelsCell(models: readonly string[], width: number): string {
	if (models.length === 0) return "-";
	const full = models.join(", ");
	if (full.length <= width) return full;
	const shown: string[] = [];
	for (const model of models) {
		const rest = models.length - shown.length - 1;
		const candidate = rest > 0 ? `${[...shown, model].join(", ")}, +${rest} more` : [...shown, model].join(", ");
		if (candidate.length > width && shown.length > 0) break;
		shown.push(model);
	}
	const rest = models.length - shown.length;
	return rest > 0 ? `${shown.join(", ")}, +${rest} more` : shown.join(", ");
}

/** The providers as a table: label, source, protocol, base URL, models and whether a key is set. */
function printTable(providers: readonly DiscoveredProvider[]): void {
	console.log(COLUMNS.map((column) => cell(column.title, column.width)).join("  ").trimEnd());
	for (const provider of providers) {
		const row: Row = {
			id: provider.id,
			label: provider.label,
			source: provider.source,
			protocol: provider.protocol,
			baseUrl: provider.baseUrl,
			models: modelsCell(provider.models, 60),
			// Never the key itself: only whether one was found.
			key: provider.apiKey.length > 0 ? "set" : "-",
			current: provider.isCurrent === true ? "*" : "",
		};
		console.log(COLUMNS.map((column) => cell(row[column.key], column.width)).join("  ").trimEnd());
	}
	for (const provider of providers) {
		for (const warning of provider.warnings ?? []) console.log(`! ${provider.id}: ${warning}`);
	}
}

function homeFlag(flags: Record<string, string>): string | undefined {
	if (flags.home === undefined) return undefined;
	if (flags.home === "true") throw new Error("--home needs a directory");
	return resolve(flags.home);
}

/**
 * `anvil discover [--json] [--home <dir>] [--import] [--id <id>] [--cwd <dir>]`.
 * Without `--import` it lists what it found; with `--import` it merges the selected providers'
 * accounts (all of them when no `--id` is given) into `<cwd>/.anvil/gateway.json`.
 */
export async function discoverCommand(
	flags: Record<string, string>,
	repeated: Record<string, string[]> = {},
): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const home = homeFlag(flags);
	const json = flags.json === "true";
	const doImport = flags.import === "true";
	const providers = await discoverProviders(home === undefined ? {} : { home });

	const wanted = (repeated.id ?? []).filter((id) => id.length > 0);
	if (wanted.length > 0) {
		const known = new Set(providers.map((provider) => provider.id));
		const unknown = wanted.filter((id) => !known.has(id));
		if (unknown.length > 0) {
			throw new Error(`unknown provider id ${unknown.join(", ")}; discovered: ${[...known].join(", ") || "(none)"}`);
		}
	}
	const selected = wanted.length === 0 ? providers : providers.filter((provider) => wanted.includes(provider.id));

	if (!doImport) {
		if (json) {
			console.log(JSON.stringify(providers.map(publicProvider), null, 2));
			return;
		}
		if (providers.length === 0) {
			console.log("no local providers found in cc-switch, Claude Code, Codex, Gemini CLI, OpenCode or the environment");
			return;
		}
		printTable(providers);
		console.log(`\n${providers.length} provider(s); import them with: anvil discover --import [--id <id>]`);
		return;
	}

	const accounts = accountsFromDiscovered(selected);
	if (accounts.length === 0) {
		const reason =
			providers.length === 0
				? "no local providers found to import"
				: selected.length === 0
					? "no provider selected to import"
					: "none of the selected providers has model ids to import; add models to .anvil/gateway.json by hand";
		throw new Error(reason);
	}
	const imported = await importDiscoveredAccounts(cwd, accounts);
	if (json) {
		console.log(
			JSON.stringify(
				{
					providers: providers.map(publicProvider),
					imported: {
						file: imported.file,
						created: imported.created,
						accountIds: imported.accountIds,
						accounts: accounts.map(publicAccount),
					},
				},
				null,
				2,
			),
		);
		return;
	}
	if (providers.length > 0) printTable(providers);
	console.log(`\n[anvil] imported ${imported.accountIds.length} account(s) into ${imported.file}`);
	for (const account of accounts) {
		const aliases = account.aliases === undefined ? "" : `  aliases: ${Object.keys(account.aliases).join(", ")}`;
		console.log(`  ${account.id}  ${account.protocol}  ${account.baseUrl}  models: ${account.models.join(", ")}${aliases}`);
	}
	console.log("[anvil] .anvil/.gitignore lists gateway.json, gateway-usage.jsonl, gateway-tokens.json and devices.json");
	console.log("start the gateway with: anvil gateway");
}
