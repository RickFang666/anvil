import type { AgentTool } from "@anvil/agent-core";
import {
	type ApprovalRequest,
	applyPolicy,
	createPolicy,
	isPermissionMode,
	PERMISSION_MODES,
	type PolicyDenial,
	resolveMode,
} from "@anvil/policy";
import { describe, expect, it } from "vitest";

function fakeTool(name: string, ran: string[], effect?: string): AgentTool<any> {
	const tool = {
		name,
		label: name,
		description: name,
		parameters: { type: "object" },
		...(effect === undefined ? {} : { effect }),
		async execute() {
			ran.push(name);
			return { content: [{ type: "text" as const, text: "ran" }], details: undefined };
		},
	};
	return tool;
}

describe("policy", () => {
	it("classifies effects from the tool, then the caller, then the built-ins", () => {
		const policy = createPolicy({ mode: "full-access", effects: { mystery: "execute", read: "write" } });
		expect(policy.effectOf({ name: "read" })).toBe("write");
		expect(policy.effectOf({ name: "read", effect: "read" })).toBe("read");
		expect(policy.effectOf({ name: "bash" })).toBe("execute");
		expect(policy.effectOf({ name: "write" })).toBe("write");
		expect(policy.effectOf({ name: "mystery" })).toBe("execute");
		expect(policy.effectOf({ name: "unheard-of" })).toBe("write");
	});

	it("lets reads through in every mode and refuses changes in read-only", async () => {
		for (const mode of PERMISSION_MODES) {
			const policy = createPolicy({ mode });
			expect(await policy.check({ name: "read" }, {})).toBeUndefined();
			expect(await policy.check({ name: "skill" }, {})).toBeUndefined();
		}

		const denials: PolicyDenial[] = [];
		const policy = createPolicy({ mode: "read-only", onDenied: (denial) => denials.push(denial) });
		expect(await policy.check({ name: "write" }, { path: "a.txt" })).toBe("mode_read_only");
		expect(await policy.check({ name: "bash" }, { command: "ls" })).toBe("mode_read_only");
		expect(denials).toEqual([
			{ tool: "write", effect: "write", mode: "read-only", reason: "mode_read_only" },
			{ tool: "bash", effect: "execute", mode: "read-only", reason: "mode_read_only" },
		]);
	});

	it("asks the approver for what the mode does not allow on its own", async () => {
		const withoutApprover = createPolicy({ mode: "approval-required" });
		expect(await withoutApprover.check({ name: "write" }, {})).toBe("no_approver");

		const requests: ApprovalRequest[] = [];
		const approving = createPolicy({
			mode: "approval-required",
			approve: (request) => {
				requests.push(request);
				return request.tool === "write" ? "allow" : "deny";
			},
		});
		expect(await approving.check({ name: "write" }, { path: "a.txt" })).toBeUndefined();
		expect(await approving.check({ name: "bash" }, { command: "rm -rf ." })).toBe("approval_denied");
		expect(requests).toEqual([
			{ tool: "write", effect: "write", mode: "approval-required", params: { path: "a.txt" } },
			{ tool: "bash", effect: "execute", mode: "approval-required", params: { command: "rm -rf ." } },
		]);

		const autoEdit = createPolicy({ mode: "auto-edit" });
		expect(await autoEdit.check({ name: "edit" }, {})).toBeUndefined();
		expect(await autoEdit.check({ name: "bash" }, {})).toBe("no_approver");

		const fullAccess = createPolicy({ mode: "full-access" });
		expect(await fullAccess.check({ name: "bash" }, {})).toBeUndefined();
		expect(await fullAccess.check({ name: "code" }, {})).toBeUndefined();
	});

	it("never runs a refused tool", async () => {
		const ran: string[] = [];
		const readOnly = createPolicy({ mode: "read-only" });
		const refused = await applyPolicy(fakeTool("write", ran), readOnly).execute("call-1", { path: "a.txt" });
		expect(refused.isError).toBe(true);
		expect(refused.content[0]).toMatchObject({ type: "text" });
		expect(refused.content.map((part) => (part.type === "text" ? part.text : "")).join("")).toContain(
			'refused in read-only mode',
		);
		expect(refused.details).toEqual({ tool: "write", effect: "write", mode: "read-only", reason: "mode_read_only" });
		expect(ran).toEqual([]);

		const allowed = await applyPolicy(fakeTool("read", ran), readOnly).execute("call-2", {});
		expect(allowed.isError).toBeUndefined();
		expect(ran).toEqual(["read"]);
	});

	it("resolves a mode against a ceiling", () => {
		expect(resolveMode({})).toEqual({ mode: "full-access" });
		expect(resolveMode({ requested: "auto-edit" })).toEqual({ mode: "auto-edit" });
		expect(resolveMode({ requested: "read-only", ceiling: "auto-edit" })).toEqual({ mode: "read-only" });
		expect(resolveMode({ inherited: "full-access", ceiling: "approval-required" })).toEqual({
			mode: "approval-required",
			clamped: { from: "full-access", to: "approval-required" },
		});
		expect(() => resolveMode({ requested: "full-access", ceiling: "auto-edit" })).toThrow(/above the ceiling/);
		expect(() => resolveMode({ requested: "yolo" })).toThrow(/unknown requested permission mode/);
		expect(() => resolveMode({ ceiling: "yolo" })).toThrow(/unknown ceiling permission mode/);

		expect(isPermissionMode("auto-edit")).toBe(true);
		expect(isPermissionMode("yolo")).toBe(false);
		expect(isPermissionMode(undefined)).toBe(false);
	});
});
