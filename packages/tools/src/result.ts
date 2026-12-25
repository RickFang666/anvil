import type { AgentToolResult } from "@anvil-agent/agent-core";

export function textResult<T>(text: string, details: T): AgentToolResult<T> {
	return { content: [{ type: "text", text }], details };
}

export function errorResult<T>(text: string, details: T): AgentToolResult<T> {
	return { content: [{ type: "text", text }], details, isError: true };
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
