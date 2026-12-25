/** A server's tools as kernel tools. */

import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import type { McpClient } from "./client.ts";
import type { McpContentBlock } from "./protocol.ts";

export type McpToolEffect = "read" | "write" | "execute";

export interface McpToolsOptions {
	/** Name tools `mcp__<server>__<tool>`, so two servers cannot collide. Default: true. */
	prefix?: boolean;
	/** The effect the policy sees. Default: `execute`, because a remote tool can do anything. */
	effect?: McpToolEffect;
}

export interface McpToolDetails {
	server: string;
	tool: string;
	isError: boolean;
}

type AgentContent =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };

function toAgentContent(block: McpContentBlock): AgentContent {
	if (block.type === "text") return { type: "text", text: typeof block.text === "string" ? block.text : "" };
	if (block.type === "image" && typeof block.data === "string") {
		return { type: "image", data: block.data, mimeType: typeof block.mimeType === "string" ? block.mimeType : "image/png" };
	}
	return { type: "text", text: JSON.stringify(block) };
}

export async function mcpTools(client: McpClient, options: McpToolsOptions = {}): Promise<AgentTool<any>[]> {
	const infos = await client.listTools();
	const prefix = options.prefix === false ? "" : `mcp__${client.name}__`;
	const effect = options.effect ?? "execute";
	const tools: AgentTool<any>[] = [];

	for (const info of infos) {
		const tool = {
			name: `${prefix}${info.name}`,
			label: info.title ?? info.name,
			description: info.description ?? `The tool "${info.name}" of the MCP server "${client.name}".`,
			parameters: (info.inputSchema ?? { type: "object" }) as object,
			effect,
			async execute(
				_toolCallId: string,
				params: unknown,
				signal?: AbortSignal,
			): Promise<AgentToolResult<McpToolDetails>> {
				const result = await client.callTool(info.name, params, signal);
				return {
					content: result.content.map(toAgentContent),
					details: { server: client.name, tool: info.name, isError: result.isError === true },
					...(result.isError === true ? { isError: true } : {}),
					...(result.structuredContent === undefined
						? {}
						: { structuredContent: result.structuredContent as AgentToolResult<any>["structuredContent"] }),
				};
			},
		};
		tools.push(tool);
	}
	return tools;
}
