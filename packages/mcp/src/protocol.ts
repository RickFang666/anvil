/** The parts of the Model Context Protocol this package speaks. */

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpToolInfo {
	name: string;
	title?: string;
	description?: string;
	inputSchema?: object;
}

/** Content blocks are open-ended: unknown kinds are carried through and rendered as text. */
export interface McpContentBlock {
	type: string;
	text?: string;
	data?: string;
	mimeType?: string;
	[key: string]: unknown;
}

export interface McpToolResult {
	content: McpContentBlock[];
	isError?: boolean;
	structuredContent?: unknown;
}

/** What a server says it can do. A capability a server does not declare is never asked for. */
export interface McpServerCapabilities {
	tools?: object;
	resources?: object;
	prompts?: object;
}

export interface McpResourceInfo {
	uri: string;
	name: string;
	title?: string;
	description?: string;
	mimeType?: string;
}

/** One entry of a `resources/read` answer: text, or base64 bytes in `blob`. */
export interface McpResourceContents {
	uri: string;
	mimeType?: string;
	text?: string;
	blob?: string;
}

/** A uri with `{name}` placeholders, for resources a server cannot list one by one. */
export interface McpResourceTemplateInfo {
	uriTemplate: string;
	name: string;
	title?: string;
	description?: string;
	mimeType?: string;
}

export interface McpPromptArgument {
	name: string;
	description?: string;
	required?: boolean;
}

export interface McpPromptInfo {
	name: string;
	title?: string;
	description?: string;
	arguments?: McpPromptArgument[];
}

export interface McpPromptMessage {
	role: string;
	content: McpContentBlock;
}

export interface McpPromptResult {
	description?: string;
	messages: McpPromptMessage[];
}
