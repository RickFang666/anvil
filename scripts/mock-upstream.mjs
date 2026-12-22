#!/usr/bin/env node
/**
 * A scripted upstream for M0 verification: it answers both wire protocols, rate-limits the first
 * account twice so failover is exercised, and replays a fixed script based on how many tool results
 * the request carries (write hello.ts, then read it back, then a final answer).
 */

import { createServer } from "node:http";

const port = Number(process.env.MOCK_PORT ?? process.argv[2] ?? 8799);
const RATE_LIMITED_KEY = "key-a";
const RATE_LIMITED_ATTEMPTS = 2;

const TEXT_CHUNKS = ["Created hello.ts ", "and read it back."];
const SUMMARY_CHUNKS = ["Goal: finish the hello.ts task. ", "State: one turn done. ", "Next: keep going."];
const WRITE_ARGS = { path: "hello.ts", content: 'export const hello = "world";\n' };
const READ_ARGS = { path: "hello.ts" };

let requestCounter = 0;
const attempts = new Map();

function toolResultCount(body, protocol) {
	if (protocol === "anthropic") {
		let count = 0;
		for (const message of body.messages ?? []) {
			if (!Array.isArray(message.content)) continue;
			for (const block of message.content) if (block?.type === "tool_result") count++;
		}
		return count;
	}
	if (protocol === "responses") {
		return (body.input ?? []).filter((item) => item?.type === "function_call_output").length;
	}
	return (body.messages ?? []).filter((message) => message?.role === "tool").length;
}

function plan(count) {
	if (count === 0) return { kind: "tool", name: "write", args: WRITE_ARGS };
	if (count === 1) return { kind: "tool", name: "read", args: READ_ARGS };
	return { kind: "text", chunks: TEXT_CHUNKS };
}

function frame(res, event, data) {
	const head = event === undefined ? "" : `event: ${event}\n`;
	res.write(`${head}data: ${JSON.stringify(data)}\n\n`);
}

function splitInTwo(text) {
	const cut = Math.ceil(text.length / 2);
	return [text.slice(0, cut), text.slice(cut)];
}

function anthropicBody(id, model, action, callId) {
	const content =
		action.kind === "tool"
			? [{ type: "tool_use", id: callId, name: action.name, input: action.args }]
			: [{ type: "text", text: action.chunks.join("") }];
	return {
		id,
		type: "message",
		role: "assistant",
		model,
		content,
		stop_reason: action.kind === "tool" ? "tool_use" : "end_turn",
		stop_sequence: null,
		usage: { input_tokens: 10, output_tokens: 20 },
	};
}

function anthropicStream(res, id, model, action, callId) {
	frame(res, "message_start", {
		type: "message_start",
		message: {
			id,
			type: "message",
			role: "assistant",
			model,
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: 10, output_tokens: 0 },
		},
	});
	if (action.kind === "tool") {
		frame(res, "content_block_start", {
			type: "content_block_start",
			index: 0,
			content_block: { type: "tool_use", id: callId, name: action.name, input: {} },
		});
		for (const piece of splitInTwo(JSON.stringify(action.args))) {
			frame(res, "content_block_delta", {
				type: "content_block_delta",
				index: 0,
				delta: { type: "input_json_delta", partial_json: piece },
			});
		}
	} else {
		frame(res, "content_block_start", {
			type: "content_block_start",
			index: 0,
			content_block: { type: "text", text: "" },
		});
		for (const chunk of action.chunks) {
			frame(res, "content_block_delta", {
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: chunk },
			});
		}
	}
	frame(res, "content_block_stop", { type: "content_block_stop", index: 0 });
	frame(res, "message_delta", {
		type: "message_delta",
		delta: { stop_reason: action.kind === "tool" ? "tool_use" : "end_turn", stop_sequence: null },
		usage: { output_tokens: 20 },
	});
	frame(res, "message_stop", { type: "message_stop" });
	res.end();
}

function openaiChunk(id, model, choices, usage) {
	return {
		id,
		object: "chat.completion.chunk",
		created: Math.floor(Date.now() / 1000),
		model,
		choices,
		...(usage === undefined ? {} : { usage }),
	};
}

function openaiBody(id, model, action, callId) {
	const message =
		action.kind === "tool"
			? {
					role: "assistant",
					content: null,
					tool_calls: [
						{ id: callId, type: "function", function: { name: action.name, arguments: JSON.stringify(action.args) } },
					],
				}
			: { role: "assistant", content: action.chunks.join("") };
	return {
		id,
		object: "chat.completion",
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [{ index: 0, message, finish_reason: action.kind === "tool" ? "tool_calls" : "stop" }],
		usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
	};
}

function openaiStream(res, id, model, action, callId) {
	const choice = (delta, finishReason = null) => [{ index: 0, delta, finish_reason: finishReason }];
	res.write(`data: ${JSON.stringify(openaiChunk(id, model, choice({ role: "assistant" })))}\n\n`);
	if (action.kind === "tool") {
		res.write(
			`data: ${JSON.stringify(
				openaiChunk(id, model, choice({ tool_calls: [{ index: 0, id: callId, type: "function", function: { name: action.name, arguments: "" } }] })),
			)}\n\n`,
		);
		for (const piece of splitInTwo(JSON.stringify(action.args))) {
			res.write(
				`data: ${JSON.stringify(
					openaiChunk(id, model, choice({ tool_calls: [{ index: 0, function: { arguments: piece } }] })),
				)}\n\n`,
			);
		}
	} else {
		for (const chunk of action.chunks) {
			res.write(`data: ${JSON.stringify(openaiChunk(id, model, choice({ content: chunk })))}\n\n`);
		}
	}
	res.write(
		`data: ${JSON.stringify(
			openaiChunk(id, model, choice({}, action.kind === "tool" ? "tool_calls" : "stop")),
		)}\n\n`,
	);
	res.write(
		`data: ${JSON.stringify(
			openaiChunk(id, model, [], { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }),
		)}\n\n`,
	);
	res.write("data: [DONE]\n\n");
	res.end();
}

function responsesBody(id, model, action, callId) {
	const output =
		action.kind === "tool"
			? [
					{
						type: "function_call",
						id: `fc_${id}`,
						call_id: callId,
						name: action.name,
						arguments: JSON.stringify(action.args),
					},
				]
			: [
					{
						type: "message",
						id: `msg_${id}`,
						role: "assistant",
						content: [{ type: "output_text", text: action.chunks.join("") }],
					},
				];
	return {
		id,
		object: "response",
		created_at: Math.floor(Date.now() / 1000),
		model,
		status: "completed",
		output,
		usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
	};
}

function responsesStream(res, id, model, action, callId) {
	frame(res, "response.created", {
		type: "response.created",
		response: { id, object: "response", created_at: 0, model, status: "in_progress", output: [] },
	});
	if (action.kind === "tool") {
		const itemId = `fc_${id}`;
		frame(res, "response.output_item.added", {
			type: "response.output_item.added",
			output_index: 0,
			item: { type: "function_call", id: itemId, call_id: callId, name: action.name, arguments: "" },
		});
		for (const piece of splitInTwo(JSON.stringify(action.args))) {
			frame(res, "response.function_call_arguments.delta", {
				type: "response.function_call_arguments.delta",
				item_id: itemId,
				output_index: 0,
				delta: piece,
			});
		}
		frame(res, "response.output_item.done", {
			type: "response.output_item.done",
			output_index: 0,
			item: {
				type: "function_call",
				id: itemId,
				call_id: callId,
				name: action.name,
				arguments: JSON.stringify(action.args),
			},
		});
	} else {
		const itemId = `msg_${id}`;
		frame(res, "response.output_item.added", {
			type: "response.output_item.added",
			output_index: 0,
			item: { type: "message", id: itemId, role: "assistant", content: [] },
		});
		for (const chunk of action.chunks) {
			frame(res, "response.output_text.delta", {
				type: "response.output_text.delta",
				item_id: itemId,
				output_index: 0,
				content_index: 0,
				delta: chunk,
			});
		}
		frame(res, "response.output_item.done", {
			type: "response.output_item.done",
			output_index: 0,
			item: {
				type: "message",
				id: itemId,
				role: "assistant",
				content: [{ type: "output_text", text: action.chunks.join("") }],
			},
		});
	}
	frame(res, "response.completed", { type: "response.completed", response: responsesBody(id, model, action, callId) });
	res.end();
}

function sendJson(res, status, body) {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json",
		"content-length": Buffer.byteLength(payload),
	});
	res.end(payload);
}

const server = createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://mock.local");
	if (req.method === "GET" && url.pathname === "/health") {
		sendJson(res, 200, { ok: true });
		return;
	}
	const protocol =
		url.pathname === "/v1/messages"
			? "anthropic"
			: url.pathname === "/v1/chat/completions"
				? "openai"
				: url.pathname === "/v1/responses"
					? "responses"
					: undefined;
	if (req.method !== "POST" || protocol === undefined) {
		sendJson(res, 404, { error: { message: `no route for ${req.method} ${url.pathname}`, type: "invalid_request_error" } });
		return;
	}

	const chunks = [];
	req.on("data", (chunk) => chunks.push(chunk));
	req.on("end", () => {
		let body;
		try {
			body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} catch {
			sendJson(res, 400, { error: { message: "body is not JSON", type: "invalid_request_error" } });
			return;
		}
		const rawKey =
			protocol === "anthropic"
				? (req.headers["x-api-key"] ?? "")
				: String(req.headers.authorization ?? "").replace(/^Bearer /, "");
		const count = toolResultCount(body, protocol);
		const attempt = (attempts.get(rawKey) ?? 0) + 1;
		attempts.set(rawKey, attempt);
		console.log(`[mock] POST ${url.pathname} key=${rawKey} attempt=${attempt} toolResults=${count}`);

		if (rawKey === RATE_LIMITED_KEY && attempt <= RATE_LIMITED_ATTEMPTS) {
			sendJson(res, 429, {
				error: { message: `rate limited (attempt ${attempt})`, type: "rate_limit_error" },
			});
			return;
		}

		const sequence = ++requestCounter;
		// A request without tools is the summarizer asking for a handoff note: it always gets text.
		const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
		const action = hasTools ? plan(count) : { kind: "text", chunks: SUMMARY_CHUNKS };
		const callId = protocol === "anthropic" ? `toolu_mock_${sequence}` : `call_mock_${sequence}`;
		const id =
			protocol === "anthropic"
				? `msg_mock_${sequence}`
				: protocol === "responses"
					? `resp_mock_${sequence}`
					: `chatcmpl_mock_${sequence}`;
		const model = typeof body.model === "string" ? body.model : "mock";

		if (body.stream === true) {
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
			if (protocol === "anthropic") anthropicStream(res, id, model, action, callId);
			else if (protocol === "responses") responsesStream(res, id, model, action, callId);
			else openaiStream(res, id, model, action, callId);
			return;
		}
		sendJson(
			res,
			200,
			protocol === "anthropic"
				? anthropicBody(id, model, action, callId)
				: protocol === "responses"
					? responsesBody(id, model, action, callId)
					: openaiBody(id, model, action, callId),
		);
	});
});

server.listen(port, "127.0.0.1", () => {
	console.log(`[mock] listening on http://127.0.0.1:${port}`);
});
