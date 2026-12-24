// A stand-in for another vendor's agent: it speaks ACP on stdio, streams a turn, asks for a
// permission, and reads and writes files through the client. Environment variables pick the
// behaviour a test needs.
//
//   FAKE_ACP_KIND             kind of the tool call it asks permission for (default: edit)
//   FAKE_ACP_SKIP_PERMISSION  ask for nothing and write straight away
//   FAKE_ACP_READ             path to read through the client, whole and as one line
//   FAKE_ACP_TERMINAL         node program to run through the client's terminal, and report on
//   FAKE_ACP_TERMINAL_HANG    run a terminal that writes its pid and never exits, then wait for it
//   FAKE_ACP_VERSION          protocol version to answer initialize with (default: 1)
//   FAKE_ACP_CRASH            die in the middle of the turn
//   FAKE_ACP_HANG             say one word, then never finish the turn
//   FAKE_ACP_IGNORE_CANCEL    keep hanging after session/cancel

const KIND = process.env.FAKE_ACP_KIND ?? "edit";

/** A command that records its own pid and then never exits, so a test can see it being stopped. */
const HANG = 'require("fs").writeFileSync("pid.txt", String(process.pid)); setInterval(() => {}, 1000);';

let buffer = "";
let nextId = 1;
const pending = new Map();
let promptResolve = null;

const send = (message) => void process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const request = (method, params) =>
	new Promise((resolve, reject) => {
		const id = nextId++;
		pending.set(id, { resolve, reject });
		send({ jsonrpc: "2.0", id, method, params });
	});

const update = (sessionId, value) => notify("session/update", { sessionId, update: value });
const text = (sessionId, value) =>
	update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });

async function turn(params) {
	const sessionId = params.sessionId;
	text(sessionId, "hello ");
	if (process.env.FAKE_ACP_READ !== undefined) {
		const path = process.env.FAKE_ACP_READ;
		const whole = await request("fs/read_text_file", { sessionId, path });
		const ranged = await request("fs/read_text_file", { sessionId, path, line: 2, limit: 1 });
		text(sessionId, `${whole.content}|${ranged.content}|`);
	}
	update(sessionId, {
		sessionUpdate: "tool_call",
		toolCallId: "call-1",
		title: "Edit outside.txt",
		kind: KIND,
		status: "pending",
	});

	let allowed = process.env.FAKE_ACP_SKIP_PERMISSION === "1";
	if (!allowed) {
		try {
			const answer = await request("session/request_permission", {
				sessionId,
				toolCall: {
					toolCallId: "call-1",
					title: "Edit outside.txt",
					name: "edit",
					kind: KIND,
					status: "pending",
					rawInput: { path: "outside.txt" },
				},
				options: [
					{ optionId: "allow-once", name: "Allow once", kind: "allow_once" },
					{ optionId: "allow-always", name: "Always allow", kind: "allow_always" },
					{ optionId: "reject-once", name: "Reject", kind: "reject_once" },
					{ optionId: "reject-always", name: "Never allow", kind: "reject_always" },
				],
			});
			const outcome = answer?.outcome ?? {};
			allowed = outcome.outcome === "selected" && String(outcome.optionId).startsWith("allow");
		} catch {
			allowed = false;
		}
	}

	let written = false;
	if (allowed) {
		try {
			await request("fs/write_text_file", {
				sessionId,
				path: "outside.txt",
				content: "written by the outside agent",
			});
			written = true;
		} catch {
			written = false;
		}
	}
	update(sessionId, {
		sessionUpdate: "tool_call_update",
		toolCallId: "call-1",
		status: written ? "completed" : "failed",
	});
	text(sessionId, written ? "world" : "no write");
	const note = await terminal(sessionId);
	if (note !== "") text(sessionId, note);
	return { stopReason: "end_turn" };
}

/** Runs a command through the client's terminal and reports what came back, or why it could not. */
async function terminal(sessionId) {
	const script = process.env.FAKE_ACP_TERMINAL_HANG === "1" ? HANG : process.env.FAKE_ACP_TERMINAL;
	if (script === undefined) return "";
	try {
		const created = await request("terminal/create", { sessionId, command: process.execPath, args: ["-e", script] });
		const terminalId = created?.terminalId;
		if (process.env.FAKE_ACP_TERMINAL_HANG === "1") {
			await request("terminal/wait_for_exit", { sessionId, terminalId });
			return "the command ended";
		}
		const waited = await request("terminal/wait_for_exit", { sessionId, terminalId });
		const output = await request("terminal/output", { sessionId, terminalId });
		await request("terminal/release", { sessionId, terminalId });
		return `[${output.output}|${output.truncated}|${JSON.stringify(waited.exitStatus ?? null)}]`;
	} catch (error) {
		return `[terminal failed: ${error?.message ?? error}]`;
	}
}

async function dispatch(method, params) {
	switch (method) {
		case "initialize":
			return {
				protocolVersion: Number(process.env.FAKE_ACP_VERSION ?? 1),
				agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false } },
				authMethods: [],
			};
		case "session/new":
			if (typeof params?.cwd !== "string" || params.cwd === "") throw new Error("session/new needs a cwd");
			return { sessionId: "outside-1" };
		case "session/prompt":
			if (process.env.FAKE_ACP_CRASH === "1") {
				process.stderr.write("fake agent crashed\n");
				process.exit(3);
			}
			if (process.env.FAKE_ACP_HANG === "1") {
				// Say something first, so a test can tell the turn has started before it abandons it.
				text(params.sessionId, "hello ");
				return new Promise((resolve) => {
					promptResolve = resolve;
				});
			}
			return turn(params);
		default:
			throw new Error(`unknown method ${method}`);
	}
}

async function handle(message) {
	if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
		const entry = pending.get(message.id);
		if (entry === undefined) return;
		pending.delete(message.id);
		if (message.error !== undefined) entry.reject(new Error(message.error.message ?? "request failed"));
		else entry.resolve(message.result);
		return;
	}
	if (message.method === "session/cancel") {
		if (process.env.FAKE_ACP_IGNORE_CANCEL !== "1") promptResolve?.({ stopReason: "cancelled" });
		return;
	}
	if (message.id === undefined) return;
	try {
		send({ jsonrpc: "2.0", id: message.id, result: await dispatch(message.method, message.params) });
	} catch (error) {
		send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String(error?.message ?? error) } });
	}
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	let index = buffer.indexOf("\n");
	while (index >= 0) {
		const line = buffer.slice(0, index).trim();
		buffer = buffer.slice(index + 1);
		index = buffer.indexOf("\n");
		if (line !== "") void handle(JSON.parse(line));
	}
});
