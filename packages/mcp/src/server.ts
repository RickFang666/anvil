/**
 * Anvil as an MCP server: the run's own tools, exposed over JSON-RPC so another agent can call
 * them. Tools are executed as they are, so the caller decides what the server may do — gate the
 * tools with `@anvil-agent/policy` before handing them over.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Readable, Writable } from "node:stream";
import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import {
	errorText,
	failure,
	isRequest,
	JSON_RPC_INTERNAL_ERROR,
	JSON_RPC_INVALID_PARAMS,
	JSON_RPC_INVALID_REQUEST,
	JSON_RPC_METHOD_NOT_FOUND,
	JSON_RPC_PARSE_ERROR,
	type JsonRpcResponse,
	RpcError,
	success,
} from "./jsonrpc.ts";
import { MCP_PROTOCOL_VERSION, type McpPromptArgument, type McpPromptMessage, type McpToolInfo, type McpToolResult } from "./protocol.ts";

export interface McpServerOptions {
	name: string;
	version: string;
	tools: readonly AgentTool<any>[];
	/** What the server offers to read by uri. Absent means the server declares no resources. */
	resources?: readonly McpServerResource[];
	/** Uris with `{name}` placeholders, for resources that cannot be listed one by one. */
	resourceTemplates?: readonly McpServerResourceTemplate[];
	/** What the server offers to expand into messages. Absent means the server declares no prompts. */
	prompts?: readonly McpServerPrompt[];
}

export interface McpServerResource {
	uri: string;
	name: string;
	description?: string;
	mimeType?: string;
	/** What the resource holds: text, or base64 bytes in `blob`. */
	read(): { text?: string; blob?: string } | Promise<{ text?: string; blob?: string }>;
}

export interface McpServerResourceTemplate {
	/** A uri with `{name}` placeholders, such as `anvil://sessions/{id}`. */
	uriTemplate: string;
	name: string;
	description?: string;
	mimeType?: string;
	/** What the resource holds, given what the placeholders matched. */
	read(values: Record<string, string>): { text?: string; blob?: string } | Promise<{ text?: string; blob?: string }>;
}

export interface McpServerPrompt {
	name: string;
	description?: string;
	arguments?: McpPromptArgument[];
	/** The messages the prompt expands to, given the arguments the caller passed. */
	messages(args: Record<string, string>): McpPromptMessage[] | Promise<McpPromptMessage[]>;
}

export interface McpServer {
	readonly name: string;
	/** The response to one message, or undefined for a notification. */
	handle(message: unknown): Promise<JsonRpcResponse | undefined>;
}

function describe(tool: AgentTool<any>): McpToolInfo {
	return {
		name: tool.name,
		title: tool.label,
		description: tool.description,
		inputSchema: (tool.parameters ?? { type: "object" }) as object,
	};
}

function toMcpResult(result: AgentToolResult<any>): McpToolResult {
	return {
		content: result.content.map((block) =>
			block.type === "text"
				? { type: "text", text: block.text }
				: { type: "image", data: block.data, mimeType: block.mimeType },
		),
		...(result.isError === true ? { isError: true } : {}),
		...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
	};
}

async function callTool(byName: Map<string, AgentTool<any>>, params: unknown): Promise<McpToolResult> {
	const record = (params ?? {}) as { name?: unknown; arguments?: unknown };
	if (typeof record.name !== "string") throw new RpcError(JSON_RPC_INVALID_PARAMS, "tools/call needs a tool name");
	const tool = byName.get(record.name);
	if (tool === undefined) throw new RpcError(JSON_RPC_INVALID_PARAMS, `unknown tool ${record.name}`);
	return toMcpResult(await tool.execute("mcp", (record.arguments ?? {}) as any));
}

/** What the placeholders of a template matched in a uri, or undefined when it does not match. */
function matchTemplate(template: string, uri: string): Record<string, string> | undefined {
	const parts = template.split(/\{([A-Za-z0-9_-]+)\}/);
	const values: Record<string, string> = {};
	let index = 0;
	for (let part = 0; part < parts.length; part += 2) {
		const literal = parts[part] ?? "";
		if (!uri.startsWith(literal, index)) return undefined;
		index += literal.length;
		const name = parts[part + 1];
		if (name === undefined) break;
		const next = parts[part + 2] ?? "";
		const end = next === "" ? uri.length : uri.indexOf(next, index);
		if (end === -1) return undefined;
		const value = uri.slice(index, end);
		// A placeholder stands for one path segment, so a slash is never part of what it matched.
		if (value.length === 0 || value.includes("/")) return undefined;
		values[name] = value;
		index = end;
	}
	return index === uri.length ? values : undefined;
}

async function readResource(
	resources: readonly McpServerResource[] | undefined,
	templates: readonly McpServerResourceTemplate[] | undefined,
	params: unknown,
): Promise<{ contents: unknown[] }> {
	if (resources === undefined && templates === undefined) {
		throw new RpcError(JSON_RPC_METHOD_NOT_FOUND, "this server has no resources");
	}
	const record = (params ?? {}) as { uri?: unknown };
	const uri = typeof record.uri === "string" ? record.uri : undefined;
	if (uri === undefined) throw new RpcError(JSON_RPC_INVALID_PARAMS, "resources/read needs a uri");
	const resource = resources?.find((entry) => entry.uri === uri);
	if (resource !== undefined) {
		const contents = await resource.read();
		return {
			contents: [
				{
					uri: resource.uri,
					...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
					...contents,
				},
			],
		};
	}
	for (const template of templates ?? []) {
		const values = matchTemplate(template.uriTemplate, uri);
		if (values === undefined) continue;
		const contents = await template.read(values);
		return {
			contents: [
				{
					uri,
					...(template.mimeType === undefined ? {} : { mimeType: template.mimeType }),
					...contents,
				},
			],
		};
	}
	throw new RpcError(JSON_RPC_INVALID_PARAMS, `unknown resource ${uri}`);
}

async function getPrompt(prompts: readonly McpServerPrompt[] | undefined, params: unknown): Promise<unknown> {
	if (prompts === undefined) throw new RpcError(JSON_RPC_METHOD_NOT_FOUND, "this server has no prompts");
	const record = (params ?? {}) as { name?: unknown; arguments?: unknown };
	const prompt = typeof record.name === "string" ? prompts.find((entry) => entry.name === record.name) : undefined;
	if (prompt === undefined) throw new RpcError(JSON_RPC_INVALID_PARAMS, `unknown prompt ${String(record.name)}`);
	const passed = record.arguments;
	const args =
		passed !== null && typeof passed === "object" && !Array.isArray(passed)
			? Object.fromEntries(Object.entries(passed as Record<string, unknown>).map(([key, value]) => [key, String(value)]))
			: {};
	return {
		...(prompt.description === undefined ? {} : { description: prompt.description }),
		messages: await prompt.messages(args),
	};
}

export function createMcpServer(options: McpServerOptions): McpServer {
	const byName = new Map(options.tools.map((tool) => [tool.name, tool]));
	const hasResources = options.resources !== undefined || options.resourceTemplates !== undefined;
	return {
		name: options.name,
		async handle(message) {
			if (!isRequest(message)) {
				return failure(null, JSON_RPC_INVALID_REQUEST, "not a JSON-RPC request");
			}
			const id = message.id;
			if (id === undefined) return undefined;
			try {
				switch (message.method) {
					case "initialize":
						return success(id, {
							protocolVersion: MCP_PROTOCOL_VERSION,
							capabilities: {
								tools: { listChanged: false },
								...(hasResources ? { resources: { listChanged: false } } : {}),
								...(options.prompts === undefined ? {} : { prompts: { listChanged: false } }),
							},
							serverInfo: { name: options.name, version: options.version },
						});
					case "ping":
						return success(id, {});
					case "tools/list":
						return success(id, { tools: options.tools.map(describe) });
					case "tools/call":
						return success(id, await callTool(byName, message.params));
					case "resources/list":
						if (!hasResources) {
							throw new RpcError(JSON_RPC_METHOD_NOT_FOUND, "this server has no resources");
						}
						return success(id, {
							resources: (options.resources ?? []).map((resource) => ({
								uri: resource.uri,
								name: resource.name,
								...(resource.description === undefined ? {} : { description: resource.description }),
								...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
							})),
						});
					case "resources/read":
						return success(id, await readResource(options.resources, options.resourceTemplates, message.params));
					case "resources/templates/list":
						if (!hasResources) {
							throw new RpcError(JSON_RPC_METHOD_NOT_FOUND, "this server has no resources");
						}
						return success(id, {
							resourceTemplates: (options.resourceTemplates ?? []).map((template) => ({
								uriTemplate: template.uriTemplate,
								name: template.name,
								...(template.description === undefined ? {} : { description: template.description }),
								...(template.mimeType === undefined ? {} : { mimeType: template.mimeType }),
							})),
						});
					case "prompts/list":
						if (options.prompts === undefined) {
							throw new RpcError(JSON_RPC_METHOD_NOT_FOUND, "this server has no prompts");
						}
						return success(id, {
							prompts: options.prompts.map((prompt) => ({
								name: prompt.name,
								...(prompt.description === undefined ? {} : { description: prompt.description }),
								...(prompt.arguments === undefined ? {} : { arguments: prompt.arguments }),
							})),
						});
					case "prompts/get":
						return success(id, await getPrompt(options.prompts, message.params));
					default:
						return failure(id, JSON_RPC_METHOD_NOT_FOUND, `unknown method ${message.method}`);
				}
			} catch (error) {
				if (error instanceof RpcError) return failure(id, error.code, error.message);
				return failure(id, JSON_RPC_INTERNAL_ERROR, errorText(error));
			}
		},
	};
}

/** Handles a single message or a batch, and collects the responses that need sending. */
export async function handleMessage(server: McpServer, message: unknown): Promise<JsonRpcResponse[]> {
	const responses: JsonRpcResponse[] = [];
	for (const entry of Array.isArray(message) ? message : [message]) {
		const response = await server.handle(entry);
		if (response !== undefined) responses.push(response);
	}
	return responses;
}

/** Serves newline-delimited JSON on a stream pair; resolves when the input ends. */
export async function serveStdio(
	server: McpServer,
	io: { input?: Readable; output?: Writable } = {},
): Promise<void> {
	const input = io.input ?? process.stdin;
	const output = io.output ?? process.stdout;
	input.setEncoding("utf8");

	let buffer = "";
	for await (const chunk of input) {
		buffer += chunk as string;
		let index = buffer.indexOf("\n");
		while (index >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			index = buffer.indexOf("\n");
			if (line === "") continue;
			for (const response of await handleLine(server, line)) output.write(`${JSON.stringify(response)}\n`);
		}
	}
}

async function handleLine(server: McpServer, line: string): Promise<JsonRpcResponse[]> {
	let message: unknown;
	try {
		message = JSON.parse(line);
	} catch {
		return [failure(null, JSON_RPC_PARSE_ERROR, "invalid JSON")];
	}
	return handleMessage(server, message);
}

export interface HttpServeOptions {
	/** Default: 0, which lets the operating system pick a free port. */
	port?: number;
	/** Default: `127.0.0.1`. */
	host?: string;
	/** Default: `/mcp`. */
	path?: string;
}

export interface HttpMcpEndpoint {
	url: string;
	close(): Promise<void>;
}

/** Serves the Streamable HTTP transport: one POST per message or batch, answered with JSON. */
export async function serveHttp(server: McpServer, options: HttpServeOptions = {}): Promise<HttpMcpEndpoint> {
	const host = options.host ?? "127.0.0.1";
	const path = options.path ?? "/mcp";
	const http = createServer((request, response) => {
		void serveRequest(server, path, request, response).catch((error: unknown) => {
			respond(response, 500, failure(null, JSON_RPC_INTERNAL_ERROR, errorText(error)));
		});
	});
	await new Promise<void>((resolve, reject) => {
		http.once("error", reject);
		http.listen(options.port ?? 0, host, resolve);
	});
	const address = http.address();
	const port = address !== null && typeof address === "object" ? address.port : (options.port ?? 0);
	return {
		url: `http://${host}:${port}${path}`,
		close: () =>
			new Promise<void>((resolve, reject) => {
				http.close((error) => (error === undefined ? resolve() : reject(error)));
			}),
	};
}

async function serveRequest(
	server: McpServer,
	path: string,
	request: IncomingMessage,
	response: ServerResponse,
): Promise<void> {
	if (request.method !== "POST" || new URL(request.url ?? "/", "http://anvil.local").pathname !== path) {
		respond(response, 405, { error: `only POST ${path} is served` });
		return;
	}
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);

	let message: unknown;
	try {
		message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		respond(response, 400, failure(null, JSON_RPC_PARSE_ERROR, "invalid JSON"));
		return;
	}
	const responses = await handleMessage(server, message);
	if (responses.length === 0) {
		response.writeHead(202).end();
		return;
	}
	respond(response, 200, Array.isArray(message) ? responses : responses[0]);
}

function respond(response: ServerResponse, status: number, body: unknown): void {
	const payload = JSON.stringify(body);
	response.writeHead(status, {
		"content-type": "application/json",
		"content-length": Buffer.byteLength(payload),
	});
	response.end(payload);
}
