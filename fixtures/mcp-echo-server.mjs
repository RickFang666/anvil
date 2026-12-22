#!/usr/bin/env node
/**
 * A minimal MCP server over stdio for tests: `echo` returns its argument, `boom` always fails, and
 * anything else is refused. It speaks newline-delimited JSON-RPC and nothing else.
 */

import { createInterface } from "node:readline";

const lines = createInterface({ input: process.stdin });

lines.on("line", (line) => {
	const trimmed = line.trim();
	if (trimmed === "") return;

	let message;
	try {
		message = JSON.parse(trimmed);
	} catch {
		return;
	}
	if (message.id === undefined) return;

	const reply = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
	const fail = (code, text) =>
		process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code, message: text } })}\n`);

	if (message.method === "initialize") {
		reply({
			protocolVersion: "2025-06-18",
			capabilities: { tools: {} },
			serverInfo: { name: "fixture", version: "0.0.0" },
		});
		return;
	}
	if (message.method === "tools/list") {
		reply({
			tools: [
				{
					name: "echo",
					title: "Echo",
					description: "Echo the text back.",
					inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
				},
				{ name: "boom", description: "Always fails.", inputSchema: { type: "object" } },
			],
		});
		return;
	}
	if (message.method === "tools/call") {
		const name = message.params?.name;
		const args = message.params?.arguments ?? {};
		if (name === "echo") {
			reply({ content: [{ type: "text", text: `echo: ${args.text}` }] });
			return;
		}
		if (name === "boom") {
			reply({ content: [{ type: "text", text: "boom" }], isError: true });
			return;
		}
		fail(-32602, `unknown tool ${name}`);
		return;
	}
	fail(-32601, `unknown method ${message.method}`);
});
