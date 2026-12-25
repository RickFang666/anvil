/**
 * Anvil as an MCP client: a server's tools become ordinary kernel tools. Two transports are
 * supported — a child process that speaks newline-delimited JSON on stdio, and the Streamable
 * HTTP transport. Every request is bounded by a timeout and can be aborted.
 */

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnProgram } from "@anvil-agent/acp-client";
import {
	errorText,
	isResponse,
	type JsonRpcId,
	type JsonRpcRequest,
	type JsonRpcResponse,
} from "./jsonrpc.ts";
import { MCP_PROTOCOL_VERSION, type McpPromptInfo, type McpPromptMessage, type McpPromptResult, type McpResourceContents, type McpResourceInfo, type McpResourceTemplateInfo, type McpServerCapabilities, type McpToolInfo, type McpToolResult } from "./protocol.ts";

const DEFAULT_TIMEOUT_MS = 30_000;

interface Transport {
	/** Resolves with the peer's answer, or undefined when the message is a notification. */
	send(message: JsonRpcRequest): Promise<JsonRpcResponse | undefined>;
	close(): Promise<void>;
}

export interface StdioServerOptions {
	command: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
}

export interface HttpServerOptions {
	url: string;
	headers?: Record<string, string>;
}

function stdioTransport(server: StdioServerOptions): Transport {
	let child: ChildProcessWithoutNullStreams;
	try {
		child = spawnProgram(server.command, server.args ?? [], {
			...(server.cwd === undefined ? {} : { cwd: server.cwd }),
			env: { ...process.env, ...server.env },
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
	} catch (error) {
		throw new Error(`mcp server ${server.command} failed to start: ${errorText(error)}`);
	}
	const pending = new Map<JsonRpcId, (response: JsonRpcResponse) => void>();
	let buffer = "";
	let stderr = "";
	let dead = false;

	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		buffer += chunk;
		let index = buffer.indexOf("\n");
		while (index >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			index = buffer.indexOf("\n");
			if (line === "") continue;
			let message: unknown;
			try {
				message = JSON.parse(line);
			} catch {
				continue;
			}
			if (!isResponse(message) || message.id === null) continue;
			const settle = pending.get(message.id);
			if (settle === undefined) continue;
			pending.delete(message.id);
			settle(message);
		}
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		stderr = `${stderr}${chunk}`.slice(-2000);
	});

	const gone = new Promise<never>((_resolve, reject) => {
		child.once("error", (error) => {
			dead = true;
			reject(new Error(`mcp server ${server.command} failed to start: ${errorText(error)}`));
		});
		child.once("exit", (code, signal) => {
			dead = true;
			const tail = stderr.trim();
			reject(
				new Error(
					`mcp server ${server.command} exited (${code ?? signal})${tail === "" ? "" : `: ${tail}`}`,
				),
			);
		});
	});
	// Every request races this promise, so an exit must never surface as an unhandled rejection.
	gone.catch(() => undefined);

	return {
		async send(message) {
			if (dead) throw new Error(`mcp server ${server.command} is not running`);
			const line = `${JSON.stringify(message)}\n`;
			if (message.id === undefined) {
				child.stdin.write(line);
				return undefined;
			}
			const id = message.id;
			const answer = new Promise<JsonRpcResponse>((resolve) => {
				pending.set(id, resolve);
			});
			try {
				child.stdin.write(line);
			} catch (error) {
				pending.delete(id);
				throw error;
			}
			return Promise.race([answer, gone]);
		},
		async close() {
			if (dead) return;
			dead = true;
			child.stdin.end();
			const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
			child.kill();
			await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		},
	};
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function ssePayloads(text: string): unknown[] {
	const payloads: unknown[] = [];
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed.startsWith("data:")) continue;
		const data = trimmed.slice("data:".length).trim();
		if (data === "" || data === "[DONE]") continue;
		payloads.push(parseJson(data));
	}
	return payloads;
}

function httpTransport(server: HttpServerOptions): Transport {
	const headers = {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		...server.headers,
	};
	return {
		async send(message) {
			const response = await fetch(server.url, { method: "POST", headers, body: JSON.stringify(message) });
			if (response.status === 202) return undefined;
			const text = await response.text();
			if (!response.ok) throw new Error(`mcp http ${response.status}: ${text}`);
			if (message.id === undefined) return undefined;
			const contentType = response.headers.get("content-type") ?? "";
			const payloads = contentType.includes("text/event-stream") ? ssePayloads(text) : [parseJson(text)];
			const match = payloads.find((entry) => isResponse(entry) && entry.id === message.id);
			return match === undefined ? undefined : (match as JsonRpcResponse);
		},
		async close() {
			// Nothing to release: every request is its own HTTP exchange.
		},
	};
}

async function guard<T>(
	promise: Promise<T>,
	label: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	let onAbort: (() => void) | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
	});
	const abort = new Promise<never>((_resolve, reject) => {
		if (signal === undefined) return;
		onAbort = () => reject(new Error(`${label} aborted`));
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([promise, timeout, abort]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
	}
}

function normalizeResult(result: unknown): McpToolResult {
	const record = (result ?? {}) as { content?: unknown; isError?: unknown; structuredContent?: unknown };
	return {
		content: Array.isArray(record.content) ? (record.content as McpToolResult["content"]) : [],
		...(record.isError === true ? { isError: true } : {}),
		...(record.structuredContent === undefined ? {} : { structuredContent: record.structuredContent }),
	};
}

export interface McpClient {
	readonly name: string;
	/** What the server declared it can do. */
	readonly capabilities: McpServerCapabilities;
	listTools(signal?: AbortSignal): Promise<McpToolInfo[]>;
	callTool(name: string, args: unknown, signal?: AbortSignal): Promise<McpToolResult>;
	listResources(signal?: AbortSignal): Promise<McpResourceInfo[]>;
	listResourceTemplates(signal?: AbortSignal): Promise<McpResourceTemplateInfo[]>;
	readResource(uri: string, signal?: AbortSignal): Promise<McpResourceContents[]>;
	listPrompts(signal?: AbortSignal): Promise<McpPromptInfo[]>;
	getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<McpPromptResult>;
	close(): Promise<void>;
}

export interface ConnectOptions {
	/** Per-request limit in milliseconds. Default: 30000. */
	timeoutMs?: number;
	clientInfo?: { name: string; version: string };
}

function normalizeCapabilities(value: unknown): McpServerCapabilities {
	const record = (value ?? {}) as Record<string, unknown>;
	const capabilities: McpServerCapabilities = {};
	for (const key of ["tools", "resources", "prompts"] as const) {
		const entry = record[key];
		if (entry !== null && typeof entry === "object") capabilities[key] = entry as object;
	}
	return capabilities;
}

async function connect(name: string, transport: Transport, options: ConnectOptions): Promise<McpClient> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	let nextId = 0;

	const request = async (method: string, params: unknown, signal?: AbortSignal): Promise<unknown> => {
		const id = ++nextId;
		const response = await guard(
			transport.send({ jsonrpc: "2.0", id, method, params }),
			`${name} ${method}`,
			timeoutMs,
			signal,
		);
		if (response === undefined) throw new Error(`${name} ${method} got no response`);
		if (response.error !== undefined) throw new Error(`${name} ${method} failed: ${response.error.message}`);
		return response.result;
	};

	const initialized = (await request("initialize", {
		protocolVersion: MCP_PROTOCOL_VERSION,
		capabilities: {},
		clientInfo: options.clientInfo ?? { name: "anvil", version: "0.1.0" },
	})) as { capabilities?: unknown } | null;
	const capabilities = normalizeCapabilities(initialized?.capabilities);
	await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" });

	return {
		name,
		capabilities,
		async listTools(signal) {
			const result = (await request("tools/list", {}, signal)) as { tools?: unknown } | null;
			return Array.isArray(result?.tools) ? (result.tools as McpToolInfo[]) : [];
		},
		async callTool(tool, args, signal) {
			return normalizeResult(await request("tools/call", { name: tool, arguments: args ?? {} }, signal));
		},
		async listResources(signal) {
			const result = (await request("resources/list", {}, signal)) as { resources?: unknown } | null;
			return Array.isArray(result?.resources) ? (result.resources as McpResourceInfo[]) : [];
		},
		async listResourceTemplates(signal) {
			const result = (await request("resources/templates/list", {}, signal)) as { resourceTemplates?: unknown } | null;
			return Array.isArray(result?.resourceTemplates) ? (result.resourceTemplates as McpResourceTemplateInfo[]) : [];
		},
		async readResource(uri, signal) {
			const result = (await request("resources/read", { uri }, signal)) as { contents?: unknown } | null;
			return Array.isArray(result?.contents) ? (result.contents as McpResourceContents[]) : [];
		},
		async listPrompts(signal) {
			const result = (await request("prompts/list", {}, signal)) as { prompts?: unknown } | null;
			return Array.isArray(result?.prompts) ? (result.prompts as McpPromptInfo[]) : [];
		},
		async getPrompt(prompt, args, signal) {
			const result = (await request("prompts/get", { name: prompt, arguments: args }, signal)) as
				| { description?: unknown; messages?: unknown }
				| null;
			return {
				...(typeof result?.description === "string" ? { description: result.description } : {}),
				messages: Array.isArray(result?.messages) ? (result.messages as McpPromptMessage[]) : [],
			};
		},
		close: () => transport.close(),
	};
}

export async function connectStdio(
	name: string,
	server: StdioServerOptions,
	options: ConnectOptions = {},
): Promise<McpClient> {
	const transport = stdioTransport(server);
	try {
		return await connect(name, transport, options);
	} catch (error) {
		await transport.close().catch(() => undefined);
		throw error;
	}
}

export async function connectHttp(
	name: string,
	server: HttpServerOptions,
	options: ConnectOptions = {},
): Promise<McpClient> {
	return connect(name, httpTransport(server), options);
}
