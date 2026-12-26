/**
 * Ready-made rule sets for `anvil policy init`: one policy for every agent in a workspace, Anvil's
 * own tools and outside ACP agents alike.
 *
 * Rules are tried in order and the first match decides, so a deny rule has to come before an ask
 * or allow catch-all. Rules carry no tool name unless the tool is the point: a `path` rule then
 * matches every tool that takes a `path` (read, write, edit, grep, an outside agent's file tools)
 * and a `command` rule every tool that takes a `command` (bash, an outside agent's terminal).
 */

import { parsePolicyRules, type PolicyRule } from "./rules.ts";

export interface PolicyTemplate {
	id: string;
	title: string;
	description: string;
	rules: PolicyRule[];
}

const PROTECT_SECRETS: PolicyTemplate = {
	id: "protect-secrets",
	title: "Protect secrets",
	description:
		"Deny reading or changing .env files, private keys, credentials and cloud or SSH configuration, from file tools and the most direct shell commands.",
	rules: [
		// Path rules: every file tool (read, write, edit, grep, an outside agent's file tools).
		{ path: "**/.env", effect: "deny" },
		{ path: "**/.env.*", effect: "deny" },
		{ path: "**/*.pem", effect: "deny" },
		{ path: "**/*.key", effect: "deny" },
		{ path: "**/*.p12", effect: "deny" },
		{ path: "**/*.pfx", effect: "deny" },
		{ path: "**/secrets", effect: "deny" },
		{ path: "**/secrets/**", effect: "deny" },
		{ path: "**/.aws", effect: "deny" },
		{ path: "**/.aws/**", effect: "deny" },
		{ path: "**/.ssh", effect: "deny" },
		{ path: "**/.ssh/**", effect: "deny" },
		{ path: "**/id_rsa*", effect: "deny" },
		{ path: "**/id_ed25519*", effect: "deny" },
		{ path: "**/credentials*", effect: "deny" },
		{ path: "**/.netrc", effect: "deny" },
		// Command rules: every shell tool. The obvious ways to read or overwrite a secret from a shell.
		{ command: "cat *.env*", effect: "deny" },
		{ command: "head *.env*", effect: "deny" },
		{ command: "tail *.env*", effect: "deny" },
		{ command: "cp *.env*", effect: "deny" },
		{ command: "mv *.env*", effect: "deny" },
		{ command: "* >*.env*", effect: "deny" },
		{ command: "*>>*.env*", effect: "deny" },
		{ command: "cat *.pem", effect: "deny" },
		{ command: "cat *.key", effect: "deny" },
		{ command: "cat *id_rsa*", effect: "deny" },
		{ command: "cat *credentials*", effect: "deny" },
	],
};

const NO_DESTRUCTIVE_COMMANDS: PolicyTemplate = {
	id: "no-destructive-commands",
	title: "No destructive commands",
	description:
		"Deny the shell commands that wipe a workspace, rewrite history, run as root, pipe a download into a shell or open permissions to everyone.",
	rules: [
		{ command: "rm -rf *", effect: "deny" },
		{ command: "rm -fr *", effect: "deny" },
		{ command: "rm -Rf *", effect: "deny" },
		{ command: "rm -fR *", effect: "deny" },
		{ command: "rm -r -f *", effect: "deny" },
		{ command: "rm -f -r *", effect: "deny" },
		{ command: "rm -rf", effect: "deny" },
		{ command: "git push --force*", effect: "deny" },
		{ command: "git push * --force*", effect: "deny" },
		{ command: "git push -f*", effect: "deny" },
		{ command: "git push * -f*", effect: "deny" },
		{ command: "git reset --hard*", effect: "deny" },
		{ command: "git clean -fd*", effect: "deny" },
		{ command: "sudo *", effect: "deny" },
		{ command: "curl * | sh*", effect: "deny" },
		{ command: "curl * | bash*", effect: "deny" },
		{ command: "curl *|sh*", effect: "deny" },
		{ command: "curl *|bash*", effect: "deny" },
		{ command: "wget * | sh*", effect: "deny" },
		{ command: "wget * | bash*", effect: "deny" },
		{ command: "wget *|sh*", effect: "deny" },
		{ command: "wget *|bash*", effect: "deny" },
		{ command: "chmod 777 *", effect: "deny" },
		{ command: "chmod -R 777 *", effect: "deny" },
	],
};

const PROTECT_LOCKFILES_AND_MIGRATIONS: PolicyTemplate = {
	id: "protect-lockfiles-and-migrations",
	title: "Protect lockfiles and migrations",
	description:
		"Deny writes and edits to dependency lockfiles (package-lock.json, pnpm-lock.yaml, yarn.lock) and to files under a migrations/ directory; reading them stays allowed.",
	rules: [
		{ tool: "write", path: "**/package-lock.json", effect: "deny" },
		{ tool: "edit", path: "**/package-lock.json", effect: "deny" },
		{ tool: "write", path: "**/pnpm-lock.yaml", effect: "deny" },
		{ tool: "edit", path: "**/pnpm-lock.yaml", effect: "deny" },
		{ tool: "write", path: "**/yarn.lock", effect: "deny" },
		{ tool: "edit", path: "**/yarn.lock", effect: "deny" },
		{ tool: "write", path: "**/migrations/**", effect: "deny" },
		{ tool: "edit", path: "**/migrations/**", effect: "deny" },
	],
};

const ASK_BEFORE_WRITES_OUTSIDE_SRC: PolicyTemplate = {
	id: "ask-before-writes-outside-src",
	title: "Ask before writes outside src/",
	description:
		"Allow writes and edits inside any src/ directory without a question and ask a person for every other write or edit. Its allow rules come first, so keep deny templates ahead of it (rulesFromTemplates does).",
	rules: [
		// The allow rule comes first so src/ writes skip the question; the catch-all ask below covers the rest.
		{ tool: "write", path: "**/src/**", effect: "allow" },
		{ tool: "edit", path: "**/src/**", effect: "allow" },
		{ tool: "write", path: "**", effect: "ask" },
		{ tool: "edit", path: "**", effect: "ask" },
	],
};

export const POLICY_TEMPLATES: readonly PolicyTemplate[] = [
	PROTECT_SECRETS,
	NO_DESTRUCTIVE_COMMANDS,
	PROTECT_LOCKFILES_AND_MIGRATIONS,
	ASK_BEFORE_WRITES_OUTSIDE_SRC,
];

/** One template by id. An unknown id names the ones that exist. */
export function policyTemplate(id: string): PolicyTemplate {
	const template = POLICY_TEMPLATES.find((entry) => entry.id === id);
	if (template === undefined) {
		throw new Error(
			`unknown policy template "${id}"; available: ${POLICY_TEMPLATES.map((entry) => entry.id).join(", ")}`,
		);
	}
	return template;
}

function ruleKey(rule: PolicyRule): string {
	return JSON.stringify([rule.tool ?? null, rule.path ?? null, rule.command ?? null, rule.effect]);
}

/**
 * The rules of the named templates, without exact duplicates. Templates whose rules are all
 * `deny` are placed before templates that ask or allow, so a catch-all `ask` can never shadow a
 * deny rule. The result is validated with `parsePolicyRules` and holds fresh objects the caller
 * may change without touching the templates.
 */
export function rulesFromTemplates(ids: readonly string[]): PolicyRule[] {
	const templates = ids.map((id) => policyTemplate(id));
	const denyOnly = templates.filter((template) => template.rules.every((rule) => rule.effect === "deny"));
	const other = templates.filter((template) => !template.rules.every((rule) => rule.effect === "deny"));
	const seen = new Set<string>();
	const rules: PolicyRule[] = [];
	for (const template of [...denyOnly, ...other]) {
		for (const rule of template.rules) {
			const key = ruleKey(rule);
			if (seen.has(key)) continue;
			seen.add(key);
			rules.push(rule);
		}
	}
	return parsePolicyRules(rules);
}
