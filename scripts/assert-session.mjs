#!/usr/bin/env node
/**
 * Checks a session directory: every JSONL entry parses, the parent chain is complete and linear, and
 * the transcript holds the full run (user prompt, assistant tool calls, matching tool results).
 */

import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const target = resolve(process.argv[2] ?? ".tmp-m0");
const nested = join(target, ".anvil", "sessions");
const dir = (await readdir(target)).some((name) => name.endsWith(".jsonl")) ? target : nested;

function fail(message) {
	console.error(`[assert-session] FAIL ${message}`);
	process.exit(1);
}

const files = (await readdir(dir)).filter((name) => name.endsWith(".jsonl"));
if (files.length === 0) fail(`no session files in ${dir}`);

for (const name of files) {
	const file = join(dir, name);
	const lines = (await readFile(file, "utf8")).split("\n").filter((line) => line.trim().length > 0);
	const entries = lines.map((line, index) => {
		try {
			return JSON.parse(line);
		} catch {
			fail(`${file}:${index + 1} is not JSON`);
		}
	});
	if (entries.length === 0) fail(`${file} has no entries`);

	const [root] = entries;
	if (root.parentId !== null) fail(`${file}: the first entry must be a root`);
	if (root.kind !== "meta") fail(`${file}: the root entry must be meta`);

	const ids = new Set();
	const toolCallIds = new Set();
	const roles = new Map();
	let toolCalls = 0;
	let toolResults = 0;

	for (const [index, entry] of entries.entries()) {
		if (ids.has(entry.id)) fail(`${file}: duplicate entry id ${entry.id}`);
		ids.add(entry.id);
		if (index > 0 && entry.parentId !== entries[index - 1].id) {
			fail(`${file}: entry ${entry.id} has parent ${entry.parentId}, expected ${entries[index - 1].id}`);
		}
		if (entry.kind !== "message") continue;
		const message = entry.payload;
		roles.set(message.role, (roles.get(message.role) ?? 0) + 1);
		if (message.role === "assistant") {
			for (const block of message.content ?? []) {
				if (block.type === "toolCall") {
					toolCalls++;
					toolCallIds.add(block.id);
				}
			}
		}
		if (message.role === "toolResult") {
			toolResults++;
			if (!toolCallIds.has(message.toolCallId)) {
				fail(`${file}: tool result ${message.toolCallId} answers no earlier tool call`);
			}
		}
	}

	for (const role of ["user", "assistant", "toolResult"]) {
		if (!roles.has(role)) fail(`${file}: no ${role} message`);
	}
	if (toolCalls === 0) fail(`${file}: no tool calls`);
	if (toolResults !== toolCalls) fail(`${file}: ${toolCalls} tool calls but ${toolResults} tool results`);

	console.log(
		`[assert-session] OK ${name}: ${entries.length} entries, roles ${JSON.stringify(Object.fromEntries(roles))}, ${toolCalls} tool calls`,
	);
}
