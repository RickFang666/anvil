import { describe, expect, it } from "vitest";
import { titleFromPrompt } from "@anvil-agent/server";

describe("titleFromPrompt", () => {
	it("keeps a short prompt whole and collapses whitespace", () => {
		expect(titleFromPrompt("Fix the math test")).toBe("Fix the math test");
		expect(titleFromPrompt("  fix\n  the\tmath test  ")).toBe("fix the math test");
	});

	it("cuts a long prompt at a word boundary with an ellipsis", () => {
		const title = titleFromPrompt("Fix the failing math test and then explain what was wrong with the add function in detail", 40);
		expect(title.length).toBeLessThanOrEqual(40);
		expect(title.endsWith("…")).toBe(true);
		expect(title).not.toMatch(/ …$/);
	});

	it("hard-cuts a long unbroken string", () => {
		const title = titleFromPrompt("a".repeat(100), 30);
		expect(title).toBe(`${"a".repeat(29)}…`);
	});
});
