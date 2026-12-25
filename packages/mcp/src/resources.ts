/**
 * A server's resources as kernel tools: what it offers, and one that reads one of them. A server
 * that does not declare the capability gets no tools, so a run never sees a tool that cannot work.
 */

import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import { obj, str } from "@anvil-agent/schema";
import type { McpClient } from "./client.ts";
import type { McpResourceContents, McpResourceInfo, McpResourceTemplateInfo } from "./protocol.ts";
import type { McpToolEffect } from "./tools.ts";

export interface McpResourceToolsOptions {
	/** Name tools `mcp__<server>__<tool>`, so two servers cannot collide. Default: true. */
	prefix?: boolean;
	/** The effect the policy sees. Default: `read`, because reading a resource changes nothing. */
	effect?: McpToolEffect;
}

export interface McpResourceDetails {
	server: string;
	resources?: McpResourceInfo[];
	templates?: McpResourceTemplateInfo[];
	contents?: McpResourceContents[];
}

type AgentContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

type EffectTool<TParameters extends object, TDetails> = AgentTool<TParameters, TDetails> & { effect: McpToolEffect };

function describe(info: McpResourceInfo): string {
	const mime = info.mimeType === undefined ? "" : ` (${info.mimeType})`;
	const about = info.description === undefined ? "" : `: ${info.description}`;
	return `${info.uri} — ${info.name}${mime}${about}`;
}

function describeTemplate(info: McpResourceTemplateInfo): string {
	const mime = info.mimeType === undefined ? "" : ` (${info.mimeType})`;
	const about = info.description === undefined ? "" : `: ${info.description}`;
	return `${info.uriTemplate} — ${info.name}${mime}${about}`;
}

function toAgentContent(contents: McpResourceContents): AgentContent[] {
	if (typeof contents.text === "string") return [{ type: "text", text: contents.text }];
	if (typeof contents.blob === "string") {
		const mimeType = contents.mimeType ?? "application/octet-stream";
		if (mimeType.startsWith("image/")) return [{ type: "image", data: contents.blob, mimeType }];
		return [{ type: "text", text: `[${mimeType} base64, ${contents.blob.length} characters]` }];
	}
	return [{ type: "text", text: JSON.stringify(contents) }];
}

const listParameters = obj({});
const readParameters = obj({
	uri: str({ minLength: 1, description: "The uri of the resource, exactly as the list gives it." }),
});

export async function mcpResourceTools(
	client: McpClient,
	options: McpResourceToolsOptions = {},
): Promise<AgentTool<any>[]> {
	if (client.capabilities.resources === undefined) return [];
	const prefix = options.prefix === false ? "" : `mcp__${client.name}__`;
	const effect = options.effect ?? "read";

	const list: EffectTool<typeof listParameters, McpResourceDetails> = {
		name: `${prefix}list_resources`,
		label: "List resources",
		description: `List the resources the MCP server "${client.name}" offers, with the uri that reads each one.`,
		parameters: listParameters,
		effect,
		async execute(_toolCallId, _params, signal) {
			const resources = await client.listResources(signal);
			const templates = await client.listResourceTemplates(signal);
			const lines = resources.map(describe);
			if (templates.length > 0) {
				lines.push("", "Templates, with {placeholders} to fill in:", ...templates.map(describeTemplate));
			}
			return {
				content: [
					{
						type: "text",
						text:
							lines.length === 0
								? `The MCP server "${client.name}" lists no resources.`
								: lines.join("\n"),
					},
				],
				details: { server: client.name, resources, templates },
			};
		},
	};

	const read: EffectTool<typeof readParameters, McpResourceDetails> = {
		name: `${prefix}read_resource`,
		label: "Read resource",
		description: `Read one resource of the MCP server "${client.name}" by the uri its list gives.`,
		parameters: readParameters,
		effect,
		async execute(_toolCallId, params, signal) {
			const contents = await client.readResource(params.uri, signal);
			return {
				content:
					contents.length === 0
						? [{ type: "text", text: "The server returned no contents." }]
						: contents.flatMap(toAgentContent),
				details: { server: client.name, contents },
			};
		},
	};

	return [list, read];
}
