/**
 * A server's prompts as kernel tools: what it offers, and one that expands one into the messages it
 * was written to produce. A server that does not declare the capability gets no tools.
 */

import type { AgentTool } from "@anvil-agent/agent-core";
import { map, obj, opt, str } from "@anvil-agent/schema";
import type { McpClient } from "./client.ts";
import type { McpPromptInfo, McpPromptMessage } from "./protocol.ts";
import type { McpToolEffect } from "./tools.ts";

export interface McpPromptToolsOptions {
	/** Name tools `mcp__<server>__<tool>`, so two servers cannot collide. Default: true. */
	prefix?: boolean;
	/** The effect the policy sees. Default: `read`, because expanding a prompt changes nothing. */
	effect?: McpToolEffect;
}

export interface McpPromptDetails {
	server: string;
	prompts?: McpPromptInfo[];
	messages?: McpPromptMessage[];
}

type EffectTool<TParameters extends object, TDetails> = AgentTool<TParameters, TDetails> & { effect: McpToolEffect };

function describe(info: McpPromptInfo): string {
	const args = info.arguments ?? [];
	const signature =
		args.length === 0
			? ""
			: ` (${args.map((argument) => `${argument.name}${argument.required === true ? "" : "?"}`).join(", ")})`;
	const about = info.description === undefined ? "" : `: ${info.description}`;
	return `${info.name}${signature}${about}`;
}

function render(messages: readonly McpPromptMessage[]): string {
	return messages
		.map((message) => {
			const content = message.content;
			const text = content.type === "text" && typeof content.text === "string" ? content.text : JSON.stringify(content);
			return `${message.role}: ${text}`;
		})
		.join("\n\n");
}

const listParameters = obj({});
const getParameters = obj({
	name: str({ minLength: 1, description: "The prompt's name, exactly as the list gives it." }),
	arguments: opt(map(str(), { description: "The prompt's arguments, each as a string." })),
});

export async function mcpPromptTools(client: McpClient, options: McpPromptToolsOptions = {}): Promise<AgentTool<any>[]> {
	if (client.capabilities.prompts === undefined) return [];
	const prefix = options.prefix === false ? "" : `mcp__${client.name}__`;
	const effect = options.effect ?? "read";

	const list: EffectTool<typeof listParameters, McpPromptDetails> = {
		name: `${prefix}list_prompts`,
		label: "List prompts",
		description: `List the prompts the MCP server "${client.name}" offers, with the arguments each one takes.`,
		parameters: listParameters,
		effect,
		async execute(_toolCallId, _params, signal) {
			const prompts = await client.listPrompts(signal);
			return {
				content: [
					{
						type: "text",
						text:
							prompts.length === 0
								? `The MCP server "${client.name}" lists no prompts.`
								: prompts.map(describe).join("\n"),
					},
				],
				details: { server: client.name, prompts },
			};
		},
	};

	const get: EffectTool<typeof getParameters, McpPromptDetails> = {
		name: `${prefix}get_prompt`,
		label: "Get prompt",
		description: `Expand one prompt of the MCP server "${client.name}" into the messages it was written to produce.`,
		parameters: getParameters,
		effect,
		async execute(_toolCallId, params, signal) {
			const result = await client.getPrompt(params.name, params.arguments ?? {}, signal);
			const parts: string[] = [];
			if (result.description !== undefined) parts.push(result.description);
			if (result.messages.length > 0) parts.push(render(result.messages));
			return {
				content: [{ type: "text", text: parts.length === 0 ? "The prompt expanded to no messages." : parts.join("\n\n") }],
				details: { server: client.name, messages: result.messages },
			};
		},
	};

	return [list, get];
}
