#!/usr/bin/env node
/**
 * Gateway overhead benchmark: how many milliseconds Anvil's gateway adds in front of an upstream.
 *
 * A scripted upstream answers all four client protocols (Anthropic Messages, OpenAI Chat
 * Completions, OpenAI Responses, Gemini generateContent) in the same protocol it is asked in, so a
 * request takes the gateway's whole path - parse, route, pool, translate, pipe, count usage - without
 * any cross-protocol translation or network latency. Each row times the same request sent straight
 * to the upstream and sent through the gateway, interleaved, and reports p50 and p95 in milliseconds.
 *
 * The run is offline, deterministic and self-contained: `node bench/overhead.mjs`. It exits non-zero
 * when a row's added p50 is over the budget (50 ms by default, see bench/README.md), when any request
 * fails, or when the gateway does not come up.
 */

import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_ITERATIONS = 25;
const DEFAULT_WARMUP = 3;
const DEFAULT_THRESHOLD_MS = 50;
const ANSWER = "Hello from the mock upstream.";

const USAGE = `Usage: node bench/overhead.mjs [options]

Options:
  --iterations <n>   measured requests per row (default ${DEFAULT_ITERATIONS})
  --warmup <n>       warm-up requests per path and row (default ${DEFAULT_WARMUP})
  --threshold <ms>   fail when a row's added p50 is over this (default ${DEFAULT_THRESHOLD_MS})
  --help             show this text

Environment: BENCH_ITERATIONS, BENCH_WARMUP, BENCH_THRESHOLD_MS set the same options.`;

function parseOptions(argv) {
	const options = {
		iterations: Number(process.env.BENCH_ITERATIONS ?? DEFAULT_ITERATIONS),
		warmup: Number(process.env.BENCH_WARMUP ?? DEFAULT_WARMUP),
		threshold: Number(process.env.BENCH_THRESHOLD_MS ?? DEFAULT_THRESHOLD_MS),
	};
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		const value = argv[index + 1];
		const read = (name) => {
			if (value === undefined || !/^\d+(\.\d+)?$/.test(value)) throw new Error(`${name} needs a number`);
			index++;
			return Number(value);
		};
		if (arg === "--help" || arg === "-h") {
			console.log(USAGE);
			process.exit(0);
		} else if (arg === "--iterations") options.iterations = read("--iterations");
		else if (arg === "--warmup") options.warmup = read("--warmup");
		else if (arg === "--threshold") options.threshold = read("--threshold");
		else throw new Error(`unknown option ${arg}; try --help`);
	}
	if (!Number.isInteger(options.iterations) || options.iterations < 1) throw new Error("--iterations must be a positive integer");
	if (!Number.isInteger(options.warmup) || options.warmup < 0) throw new Error("--warmup must be a non-negative integer");
	if (!(options.threshold >= 0)) throw new Error("--threshold must be a non-negative number");
	return options;
}

// ---------------------------------------------------------------------------------------------
// The scripted upstream: one answer per protocol, in that protocol's own wire format.
// ---------------------------------------------------------------------------------------------

function frame(event, data) {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function anthropicBody(model) {
	return {
		id: "msg_bench",
		type: "message",
		role: "assistant",
		model,
		content: [{ type: "text", text: ANSWER }],
		stop_reason: "end_turn",
		stop_sequence: null,
		usage: { input_tokens: 8, output_tokens: 6 },
	};
}

function anthropicStream(model) {
	return [
		frame("message_start", {
			type: "message_start",
			message: {
				id: "msg_bench",
				type: "message",
				role: "assistant",
				model,
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 8, output_tokens: 0 },
			},
		}),
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
		frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } }),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
		frame("message_delta", {
			type: "message_delta",
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 6 },
		}),
		frame("message_stop", { type: "message_stop" }),
	].join("");
}

function openaiBody(model) {
	return {
		id: "chatcmpl_bench",
		object: "chat.completion",
		created: 0,
		model,
		choices: [{ index: 0, message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }],
		usage: { prompt_tokens: 8, completion_tokens: 6, total_tokens: 14 },
	};
}

function openaiStream(model) {
	const chunk = (choices, usage) => ({
		id: "chatcmpl_bench",
		object: "chat.completion.chunk",
		created: 0,
		model,
		choices,
		...(usage === undefined ? {} : { usage }),
	});
	const choice = (delta, finishReason = null) => [{ index: 0, delta, finish_reason: finishReason }];
	return [
		`data: ${JSON.stringify(chunk(choice({ role: "assistant" })))}\n\n`,
		`data: ${JSON.stringify(chunk(choice({ content: ANSWER })))}\n\n`,
		`data: ${JSON.stringify(chunk(choice({}, "stop")))}\n\n`,
		`data: ${JSON.stringify(chunk([], { prompt_tokens: 8, completion_tokens: 6, total_tokens: 14 }))}\n\n`,
		"data: [DONE]\n\n",
	].join("");
}

function responsesBody(model) {
	return {
		id: "resp_bench",
		object: "response",
		created_at: 0,
		model,
		status: "completed",
		output: [{ type: "message", id: "msg_bench", role: "assistant", content: [{ type: "output_text", text: ANSWER }] }],
		usage: { input_tokens: 8, output_tokens: 6, total_tokens: 14 },
	};
}

function responsesStream(model) {
	return [
		frame("response.created", {
			type: "response.created",
			response: { id: "resp_bench", object: "response", created_at: 0, model, status: "in_progress", output: [] },
		}),
		frame("response.output_item.added", {
			type: "response.output_item.added",
			output_index: 0,
			item: { type: "message", id: "msg_bench", role: "assistant", content: [] },
		}),
		frame("response.output_text.delta", {
			type: "response.output_text.delta",
			item_id: "msg_bench",
			output_index: 0,
			content_index: 0,
			delta: ANSWER,
		}),
		frame("response.output_item.done", {
			type: "response.output_item.done",
			output_index: 0,
			item: { type: "message", id: "msg_bench", role: "assistant", content: [{ type: "output_text", text: ANSWER }] },
		}),
		frame("response.completed", { type: "response.completed", response: responsesBody(model) }),
	].join("");
}

function geminiBody(model) {
	return {
		responseId: "resp_bench",
		modelVersion: model,
		candidates: [{ content: { role: "model", parts: [{ text: ANSWER }] }, finishReason: "STOP" }],
		usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 6, totalTokenCount: 14 },
	};
}

function geminiStream(model) {
	return [
		`data: ${JSON.stringify({
			responseId: "resp_bench",
			modelVersion: model,
			candidates: [{ content: { role: "model", parts: [{ text: ANSWER }] } }],
		})}\n\n`,
		`data: ${JSON.stringify({
			responseId: "resp_bench",
			modelVersion: model,
			candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP" }],
			usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 6, totalTokenCount: 14 },
		})}\n\n`,
	].join("");
}

/** One scripted upstream that answers each client protocol in that same protocol. */
async function startMockUpstream() {
	const server = createServer((req, res) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			const url = new URL(req.url ?? "/", "http://mock.local");
			if (req.method === "GET" && url.pathname === "/health") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end('{"ok":true}');
				return;
			}
			let body = {};
			try {
				body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
			} catch {
				body = {};
			}
			const gemini = /\/models\/([^/:]+):(generateContent|streamGenerateContent)$/.exec(url.pathname);
			let kind;
			if (url.pathname === "/v1/messages") kind = "anthropic";
			else if (url.pathname === "/v1/chat/completions") kind = "openai";
			else if (url.pathname === "/v1/responses") kind = "responses";
			else if (gemini !== null) kind = "gemini";
			if (req.method !== "POST" || kind === undefined) {
				res.writeHead(404, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { message: `no route for ${req.method} ${url.pathname}` } }));
				return;
			}
			const model =
				kind === "gemini" ? decodeURIComponent(gemini[1]) : typeof body.model === "string" ? body.model : "bench-model";
			const stream = kind === "gemini" ? gemini[2] === "streamGenerateContent" : body.stream === true;
			const [type, payload] = {
				anthropic: stream ? ["text/event-stream", anthropicStream(model)] : ["application/json", JSON.stringify(anthropicBody(model))],
				openai: stream ? ["text/event-stream", openaiStream(model)] : ["application/json", JSON.stringify(openaiBody(model))],
				responses: stream ? ["text/event-stream", responsesStream(model)] : ["application/json", JSON.stringify(responsesBody(model))],
				gemini: stream ? ["text/event-stream", geminiStream(model)] : ["application/json", JSON.stringify(geminiBody(model))],
			}[kind];
			res.writeHead(200, {
				"content-type": type,
				"content-length": Buffer.byteLength(payload),
				...(stream ? { "cache-control": "no-cache" } : {}),
			});
			res.end(payload);
		});
	});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	return { server, url: `http://127.0.0.1:${address.port}` };
}

// ---------------------------------------------------------------------------------------------
// The gateway: the real CLI, started on an ephemeral port with an accounts file for the mock.
// ---------------------------------------------------------------------------------------------

async function startGateway(upstreamUrl) {
	const dir = await mkdtemp(join(tmpdir(), "anvil-bench-"));
	const accountsPath = join(dir, "gateway.json");
	await writeFile(
		accountsPath,
		JSON.stringify(
			{
				accounts: [
					{
						id: "bench-anthropic",
						provider: "bench-anthropic",
						protocol: "anthropic-messages",
						baseUrl: upstreamUrl,
						apiKey: "bench-key",
						models: ["bench-anthropic"],
					},
					{
						id: "bench-openai-chat",
						provider: "bench-openai",
						protocol: "openai-chat-completions",
						baseUrl: upstreamUrl,
						apiKey: "bench-key",
						models: ["bench-openai-chat"],
					},
					{
						id: "bench-openai-responses",
						provider: "bench-openai",
						protocol: "openai-responses",
						baseUrl: upstreamUrl,
						apiKey: "bench-key",
						models: ["bench-openai-responses"],
					},
					{
						id: "bench-gemini",
						provider: "bench-google",
						protocol: "gemini-generate-content",
						baseUrl: upstreamUrl,
						apiKey: "bench-key",
						models: ["bench-gemini"],
					},
				],
			},
			null,
			2,
		),
	);
	// The CLI runs from its TypeScript sources through the workspace's own tsx, as `pnpm anvil` does.
	const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
	const child = spawn(
		process.execPath,
		[
			tsx,
			join(root, "apps", "cli", "bin", "anvil.ts"),
			"gateway",
			"--accounts",
			accountsPath,
			"--port",
			"0",
			"--no-usage-file",
			"--no-tokens-file",
		],
		{ cwd: root, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" },
	);
	let output = "";
	let errors = "";
	const url = await new Promise((resolveUrl, rejectUrl) => {
		const timer = setTimeout(() => {
			rejectUrl(new Error(`gateway did not start within 20s\n${output}${errors}`));
		}, 20_000);
		const onData = (chunk) => {
			output += chunk.toString("utf8");
			const match = /\[gateway\] listening on (http:\/\/\S+),/.exec(output);
			if (match !== null) {
				clearTimeout(timer);
				resolveUrl(match[1]);
			}
		};
		child.stdout.on("data", onData);
		child.stderr.on("data", (chunk) => {
			errors += chunk.toString("utf8");
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			rejectUrl(new Error(`gateway exited with code ${code} before listening\n${output}${errors}`));
		});
	});
	const stop = async () => {
		// On POSIX the gateway runs in its own process group (tsx and the node process it starts), so
		// one signal to the group stops both; on Windows the child is the tsx shim itself.
		const kill = (signal) => {
			try {
				if (process.platform !== "win32" && child.pid !== undefined) process.kill(-child.pid, signal);
				else child.kill(signal);
			} catch {
				// Already gone.
			}
		};
		kill("SIGTERM");
		await new Promise((resolveExit) => {
			if (child.exitCode !== null || child.signalCode !== null) {
				resolveExit();
				return;
			}
			const timer = setTimeout(() => {
				kill("SIGKILL");
				resolveExit();
			}, 3_000);
			child.once("exit", () => {
				clearTimeout(timer);
				resolveExit();
			});
		});
		await rm(dir, { recursive: true, force: true });
	};
	return { url, stop };
}

// ---------------------------------------------------------------------------------------------
// The benchmark itself.
// ---------------------------------------------------------------------------------------------

const PROTOCOLS = [
	{
		label: "Anthropic /v1/messages",
		model: "bench-anthropic",
		path: () => "/v1/messages",
		body: (stream) => ({
			model: "bench-anthropic",
			max_tokens: 32,
			stream,
			messages: [{ role: "user", content: "Say hello." }],
		}),
	},
	{
		label: "OpenAI /v1/chat/completions",
		model: "bench-openai-chat",
		path: () => "/v1/chat/completions",
		body: (stream) => ({
			model: "bench-openai-chat",
			max_tokens: 32,
			stream,
			messages: [{ role: "user", content: "Say hello." }],
		}),
	},
	{
		label: "OpenAI /v1/responses",
		model: "bench-openai-responses",
		path: () => "/v1/responses",
		body: (stream) => ({
			model: "bench-openai-responses",
			input: "Say hello.",
			max_output_tokens: 32,
			stream,
		}),
	},
	{
		label: "Gemini :generateContent",
		model: "bench-gemini",
		path: (stream) =>
			`/v1beta/models/bench-gemini:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`,
		body: () => ({
			contents: [{ role: "user", parts: [{ text: "Say hello." }] }],
			generationConfig: { maxOutputTokens: 32 },
		}),
	},
];

async function measure(url, protocol, stream) {
	const payload = JSON.stringify(protocol.body(stream));
	const init = {
		method: "POST",
		headers: { "content-type": "application/json", accept: stream ? "text/event-stream" : "application/json" },
		body: payload,
	};
	const started = performance.now();
	const response = await fetch(`${url}${protocol.path(stream)}`, init);
	const text = await response.text();
	const elapsed = performance.now() - started;
	if (response.status !== 200) {
		throw new Error(`${protocol.label} (${stream ? "stream" : "json"}) answered HTTP ${response.status}: ${text.slice(0, 200)}`);
	}
	if (!text.includes(ANSWER)) {
		throw new Error(`${protocol.label} (${stream ? "stream" : "json"}) answered without the scripted text: ${text.slice(0, 200)}`);
	}
	return elapsed;
}

function percentile(sorted, q) {
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
	return sorted[index];
}

function summarize(samples) {
	const sorted = [...samples].sort((left, right) => left - right);
	return { p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95) };
}

function pad(value, width) {
	return String(value).padStart(width);
}

function ms(value) {
	return value.toFixed(2);
}

async function main() {
	const options = parseOptions(process.argv.slice(2));
	const upstream = await startMockUpstream();
	let gateway;
	try {
		gateway = await startGateway(upstream.url);
		const rows = [];
		for (const protocol of PROTOCOLS) {
			for (const stream of [false, true]) {
				const mode = stream ? "stream" : "json";
				for (let i = 0; i < options.warmup; i++) {
					await measure(upstream.url, protocol, stream);
					await measure(gateway.url, protocol, stream);
				}
				const direct = [];
				const through = [];
				const added = [];
				for (let i = 0; i < options.iterations; i++) {
					let directMs;
					let gatewayMs;
					if (i % 2 === 0) {
						directMs = await measure(upstream.url, protocol, stream);
						gatewayMs = await measure(gateway.url, protocol, stream);
					} else {
						gatewayMs = await measure(gateway.url, protocol, stream);
						directMs = await measure(upstream.url, protocol, stream);
					}
					direct.push(directMs);
					through.push(gatewayMs);
					added.push(gatewayMs - directMs);
				}
				rows.push({
					label: protocol.label,
					mode,
					direct: summarize(direct),
					gateway: summarize(through),
					added: summarize(added),
				});
			}
		}

		console.log("Anvil gateway overhead: mock upstream, no network, same-protocol forwarding");
		console.log(
			`node ${process.version} on ${process.platform}; ${options.iterations} requests per row after ${options.warmup} warm-up requests; p50 budget ${ms(options.threshold)} ms`,
		);
		console.log("");
		const labelWidth = Math.max(...rows.map((row) => row.label.length));
		const header = `${"protocol".padEnd(labelWidth)}  ${pad("mode", 6)}  ${pad("direct p50", 10)}  ${pad("direct p95", 10)}  ${pad("gateway p50", 11)}  ${pad("gateway p95", 11)}  ${pad("added p50", 9)}  ${pad("added p95", 9)}`;
		console.log(header);
		console.log("-".repeat(header.length));
		for (const row of rows) {
			console.log(
				`${row.label.padEnd(labelWidth)}  ${pad(row.mode, 6)}  ${pad(ms(row.direct.p50), 10)}  ${pad(ms(row.direct.p95), 10)}  ${pad(ms(row.gateway.p50), 11)}  ${pad(ms(row.gateway.p95), 11)}  ${pad(ms(row.added.p50), 9)}  ${pad(ms(row.added.p95), 9)}`,
			);
		}
		console.log("");
		console.log("All times in milliseconds. added = gateway - direct for the same request, paired and interleaved.");
		const over = rows.filter((row) => row.added.p50 > options.threshold);
		if (over.length > 0) {
			for (const row of over) {
				console.error(`FAIL ${row.label} (${row.mode}): added p50 ${ms(row.added.p50)} ms is over the ${ms(options.threshold)} ms budget`);
			}
			process.exitCode = 1;
		} else {
			const worst = rows.reduce((best, row) => (row.added.p50 > best.added.p50 ? row : best), rows[0]);
			console.log(
				`ok: every added p50 is within the ${ms(options.threshold)} ms budget (worst ${ms(worst.added.p50)} ms, ${worst.label} ${worst.mode})`,
			);
		}
	} finally {
		if (gateway !== undefined) await gateway.stop();
		upstream.server.closeAllConnections();
		await new Promise((resolve) => upstream.server.close(() => resolve()));
	}
}

await main().catch((error) => {
	console.error(`bench failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
