/**
 * Rules that sit on top of a permission mode. The mode says what a kind of tool may do at all; a
 * rule says what one particular call may do. A `deny` rule always refuses, an `ask` rule always
 * asks, and an `allow` rule only skips the question — it never widens what the mode permits.
 */

export const RULE_EFFECTS = ["allow", "deny", "ask"] as const;

export type RuleEffect = (typeof RULE_EFFECTS)[number];

export interface PolicyRule {
	/** Glob against the tool's name. `*` matches any run of characters, `?` exactly one. */
	tool?: string;
	/** Glob against the call's `path`. `*` and `?` stay inside one segment, `**` crosses segments. */
	path?: string;
	/** Glob against the call's `command`. `*` matches any run of characters, `?` exactly one. */
	command?: string;
	effect: RuleEffect;
}

const RULE_FIELDS = ["tool", "path", "command", "effect"];

const PATTERN_FIELDS = ["tool", "path", "command"] as const;

function isRuleEffect(value: unknown): value is RuleEffect {
	return typeof value === "string" && (RULE_EFFECTS as readonly string[]).includes(value);
}

/**
 * The `rules` setting of a configuration file. Throws an error that names the rule and the field
 * that is wrong, so the caller can put it in front of the user.
 */
export function parsePolicyRules(value: unknown): PolicyRule[] {
	if (!Array.isArray(value)) throw new Error("an array of rule objects");
	return value.map((entry, index) => {
		const at = `rule ${index + 1}`;
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
			throw new Error(`${at} must be an object`);
		}
		const record = entry as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			if (!RULE_FIELDS.includes(key)) throw new Error(`${at} has an unknown field "${key}"`);
		}
		if (!isRuleEffect(record.effect)) {
			throw new Error(`${at}: "effect" must be ${RULE_EFFECTS.join(", ")}`);
		}
		const rule: PolicyRule = { effect: record.effect };
		for (const key of PATTERN_FIELDS) {
			const pattern = record[key];
			if (pattern === undefined) continue;
			if (typeof pattern !== "string" || pattern.trim() === "") {
				throw new Error(`${at}: "${key}" must be a non-empty pattern`);
			}
			rule[key] = pattern;
		}
		if (rule.tool === undefined && rule.path === undefined && rule.command === undefined) {
			throw new Error(`${at} must name a tool, a path or a command`);
		}
		return rule;
	});
}

const compiled = new Map<string, RegExp>();

function matcher(pattern: string, segments: boolean): RegExp {
	const key = `${segments ? "path" : "text"}:${pattern}`;
	const known = compiled.get(key);
	if (known !== undefined) return known;
	let source = "";
	for (let index = 0; index < pattern.length; index += 1) {
		const char = pattern[index];
		if (char === "*" && pattern[index + 1] === "*") {
			if (segments && pattern[index + 2] === "/") {
				source += "(?:.*/)?";
				index += 2;
			} else {
				source += ".*";
				index += 1;
			}
		} else if (char === "*") source += segments ? "[^/]*" : ".*";
		else if (char === "?") source += segments ? "[^/]" : ".";
		else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	}
	const regex = new RegExp(`^${source}$`);
	compiled.set(key, regex);
	return regex;
}

function paramString(params: unknown, key: string): string | undefined {
	if (typeof params !== "object" || params === null) return undefined;
	const value = (params as Record<string, unknown>)[key];
	return typeof value === "string" ? value : undefined;
}

function normalizePath(path: string): string {
	return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** The first rule whose every named field matches the call, or undefined when none does. */
export function matchRule(
	rules: readonly PolicyRule[],
	tool: string,
	params: unknown,
): PolicyRule | undefined {
	for (const rule of rules) {
		if (rule.tool !== undefined && !matcher(rule.tool, false).test(tool)) continue;
		if (rule.path !== undefined) {
			const path = paramString(params, "path");
			if (path === undefined || !matcher(rule.path, true).test(normalizePath(path))) continue;
		}
		if (rule.command !== undefined) {
			const command = paramString(params, "command");
			if (command === undefined || !matcher(rule.command, false).test(command)) continue;
		}
		return rule;
	}
	return undefined;
}

/** What a rule says about itself, for a message the model or the person reads. */
export function describeRule(rule: PolicyRule): string {
	const parts: string[] = [];
	if (rule.tool !== undefined) parts.push(`tool "${rule.tool}"`);
	if (rule.path !== undefined) parts.push(`path "${rule.path}"`);
	if (rule.command !== undefined) parts.push(`command "${rule.command}"`);
	return parts.join(", ");
}
