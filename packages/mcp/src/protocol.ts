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
