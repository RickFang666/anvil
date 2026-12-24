/**
 * The page the UI serves: one document, one stylesheet and one script, none of them built. Every
 * value that comes from a run is written with `textContent`, so a tool result or a model answer can
 * never become markup.
 */

export const PAGE_HTML = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>Anvil</title>
		<link rel="stylesheet" href="/app.css" />
	</head>
	<body>
		<header class="top">
			<div class="brand">Anvil</div>
			<div class="cwd" id="cwd"></div>
			<label class="field">Model <input id="model" type="text" spellcheck="false" /></label>
			<label class="field">
				Permission
				<select id="permission"></select>
			</label>
			<button id="new-session" type="button">New session</button>
			<div class="status" id="status">idle</div>
		</header>
		<main class="layout">
			<aside class="panel">
				<h2>Sessions</h2>
				<ul class="sessions" id="sessions"></ul>
			</aside>
			<section class="panel chat">
				<div class="transcript" id="transcript"></div>
				<div class="approvals" id="approvals"></div>
				<form class="composer" id="composer">
					<textarea
						id="prompt"
						rows="3"
						placeholder="Ask Anvil to do something. Enter sends, Shift+Enter adds a line."
					></textarea>
					<div class="actions">
						<button id="send" type="submit">Send</button>
						<button id="stop" type="button" hidden>Stop</button>
					</div>
				</form>
			</section>
			<aside class="panel inspector">
				<h2>Run</h2>
				<dl class="usage" id="usage"></dl>
				<h2>Events</h2>
				<ol class="events" id="events"></ol>
			</aside>
		</main>
		<script src="/app.js" defer></script>
	</body>
</html>
`;

export const APP_CSS = `:root {
	color-scheme: dark;
	--bg: #101216;
	--panel: #171a20;
	--line: #262b33;
	--text: #d7dbe0;
	--dim: #8b93a0;
	--accent: #e0913a;
	--ok: #5fb37a;
	--bad: #d96a5b;
	--add: #2f6b43;
	--del: #6b2f2f;
}

* {
	box-sizing: border-box;
}

body {
	margin: 0;
	height: 100vh;
	display: flex;
	flex-direction: column;
	background: var(--bg);
	color: var(--text);
	font: 13px/1.5 ui-sans-serif, system-ui, "Segoe UI", sans-serif;
}

.top {
	display: flex;
	align-items: center;
	gap: 14px;
	padding: 10px 16px;
	border-bottom: 1px solid var(--line);
	background: var(--panel);
}

.brand {
	font-weight: 700;
	letter-spacing: 0.04em;
	color: var(--accent);
}

.cwd {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: var(--dim);
	font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
}

.field {
	display: flex;
	align-items: center;
	gap: 6px;
	color: var(--dim);
}

input,
select,
textarea,
button {
	font: inherit;
	color: var(--text);
	background: #0d0f13;
	border: 1px solid var(--line);
	border-radius: 6px;
	padding: 5px 8px;
}

button {
	cursor: pointer;
	background: #1f242c;
}

button:hover {
	border-color: var(--accent);
}

.status {
	min-width: 90px;
	text-align: right;
	color: var(--dim);
}

.status.running {
	color: var(--accent);
}

.status.error {
	color: var(--bad);
}

.layout {
	flex: 1;
	min-height: 0;
	display: grid;
	grid-template-columns: 240px minmax(0, 1fr) 300px;
	gap: 1px;
	background: var(--line);
}

.panel {
	min-height: 0;
	display: flex;
	flex-direction: column;
	padding: 12px;
	background: var(--panel);
	overflow: hidden;
}

.panel h2 {
	margin: 0 0 8px;
	font-size: 11px;
	text-transform: uppercase;
	letter-spacing: 0.08em;
	color: var(--dim);
}

.sessions,
.events {
	list-style: none;
	margin: 0;
	padding: 0;
	overflow-y: auto;
}

.sessions button {
	display: block;
	width: 100%;
	margin-bottom: 6px;
	text-align: left;
	background: #12151a;
}

.sessions .meta,
.events .meta {
	display: block;
	color: var(--dim);
	font-size: 11px;
}

.sessions button.current {
	border-color: var(--accent);
}

.chat {
	padding: 0;
}

.transcript {
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	padding: 14px;
}

.bubble {
	margin-bottom: 12px;
	padding: 9px 11px;
	border: 1px solid var(--line);
	border-radius: 8px;
	background: #12151a;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.bubble.user {
	border-color: #33414f;
	background: #141b22;
}

.bubble.error {
	border-color: var(--bad);
	color: #f0b5ad;
}

.role {
	display: block;
	margin-bottom: 4px;
	font-size: 10px;
	text-transform: uppercase;
	letter-spacing: 0.08em;
	color: var(--dim);
}

.tool {
	margin-bottom: 10px;
	border: 1px solid var(--line);
	border-radius: 8px;
	background: #0f1216;
}

.tool summary {
	cursor: pointer;
	padding: 7px 10px;
	color: var(--accent);
	font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
}

.tool.error summary {
	color: var(--bad);
}

.tool pre,
.diff {
	margin: 0;
	padding: 8px 10px;
	border-top: 1px solid var(--line);
	overflow-x: auto;
	font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
	font-size: 12px;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.diff .add {
	background: var(--add);
}

.diff .del {
	background: var(--del);
}

.approvals:empty {
	display: none;
}

.approval {
	margin: 0 14px 10px;
	padding: 10px;
	border: 1px solid var(--accent);
	border-radius: 8px;
	background: #1c1710;
}

.approval .actions {
	margin-top: 8px;
}

.composer {
	border-top: 1px solid var(--line);
	padding: 10px 14px 12px;
}

.composer textarea {
	width: 100%;
	resize: vertical;
}

.actions {
	display: flex;
	gap: 8px;
	margin-top: 8px;
}

.usage {
	margin: 0 0 14px;
	display: grid;
	grid-template-columns: auto 1fr;
	gap: 2px 10px;
}

.usage dt {
	color: var(--dim);
}

.usage dd {
	margin: 0;
	overflow-wrap: anywhere;
}

.events li {
	padding: 4px 0;
	border-bottom: 1px solid #1d2128;
	font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
	font-size: 11px;
}

.events .type {
	color: var(--accent);
}

@media (max-width: 1000px) {
	.layout {
		grid-template-columns: minmax(0, 1fr);
	}
	.panel:not(.chat) {
		display: none;
	}
}
`;

export const APP_JS = `"use strict";

const state = { sessionId: null, running: false, controller: null, model: "", permission: "full-access" };

const node = (id) => document.getElementById(id);
const el = (tag, className, text) => {
	const element = document.createElement(tag);
	if (className !== undefined) element.className = className;
	if (text !== undefined) element.textContent = text;
	return element;
};

const transcript = node("transcript");
const events = node("events");
const usage = node("usage");
const sessions = node("sessions");
const approvals = node("approvals");
const promptBox = node("prompt");
const statusBox = node("status");

function setStatus(text, kind) {
	statusBox.textContent = text;
	statusBox.className = "status" + (kind === undefined ? "" : " " + kind);
}

async function api(path, init) {
	const response = await fetch(path, init);
	if (!response.ok) {
		const body = await response.json().catch(() => ({}));
		throw new Error(body.error === undefined ? response.status + " " + response.statusText : body.error);
	}
	return response.json();
}

function scrollToEnd() {
	transcript.scrollTop = transcript.scrollHeight;
}

function bubble(role, text, extra) {
	const box = el("div", "bubble " + role + (extra === undefined ? "" : " " + extra));
	box.append(el("span", "role", role));
	box.append(el("div", "text", text));
	return box;
}

function diffNode(diff) {
	const pre = el("pre", "diff");
	for (const line of diff.split("\\n")) {
		const row = el("span", line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : undefined, line + "\\n");
		pre.append(row);
	}
	return pre;
}

function toolBlock(name, args) {
	const details = el("details", "tool");
	details.append(el("summary", null, name));
	details.append(el("pre", "tool-args", JSON.stringify(args === undefined ? {} : args, null, 2)));
	const output = el("div", "tool-output");
	details.append(output);
	return { node: details, output };
}

function fillTool(block, result, isError) {
	block.node.classList.toggle("error", isError === true);
	block.output.replaceChildren();
	const content = result && result.content ? result.content : [];
	const text = content.map((part) => (part.type === "text" ? part.text : "[image]")).join("");
	if (text !== "") block.output.append(el("pre", "tool-text", text));
	const diff = result && result.details ? result.details.diff : undefined;
	if (typeof diff === "string" && diff !== "") block.output.append(diffNode(diff));
	if (isError === true) block.node.open = true;
}

function renderTranscript(messages) {
	transcript.replaceChildren();
	const blocks = new Map();
	for (const message of messages) {
		if (message.role === "user") {
			transcript.append(bubble("user", message.text));
		} else if (message.role === "assistant") {
			if (message.text !== "") transcript.append(bubble("assistant", message.text));
			for (const call of message.toolCalls === undefined ? [] : message.toolCalls) {
				const block = toolBlock(call.name, call.args);
				blocks.set(call.id, block);
				transcript.append(block.node);
			}
			if (message.error !== undefined) transcript.append(bubble("error", message.error));
		} else if (message.role === "toolResult") {
			const block = blocks.get(message.toolCallId);
			if (block === undefined) {
				const standalone = toolBlock(message.toolName === undefined ? "tool" : message.toolName, {});
				fillTool(standalone, { content: [{ type: "text", text: message.text }], details: message.details }, message.isError);
				transcript.append(standalone.node);
			} else {
				fillTool(block, { content: [{ type: "text", text: message.text }], details: message.details }, message.isError);
			}
		}
	}
	scrollToEnd();
}

function describe(event) {
	switch (event.type) {
		case "session.created":
			return event.model.provider + "/" + event.model.model;
		case "session.forked":
			return "from " + event.from;
		case "session.compacted":
			return "dropped " + event.droppedEntries + " entries";
		case "session.entry":
			return event.entry.kind;
		case "run.started":
			return event.prompt.replace(/\\s+/g, " ").slice(0, 70);
		case "run.finished":
			return event.error === undefined ? event.stopReason : event.stopReason + ": " + event.error;
		case "run.budget_exceeded":
			return event.limit + " " + event.spent + "/" + event.limitValue;
		case "provider.retry":
			return "attempt " + event.attempt + " in " + event.delayMs + "ms";
		case "tool.started":
			return event.tool;
		case "tool.finished":
			return event.tool + (event.isError ? " failed" : " ok");
		case "policy.denied":
			return event.tool + " (" + event.effect + ") " + event.reason;
		case "hook.failed":
			return event.hook + (event.tool === undefined ? "" : " " + event.tool) + ": " + event.failure;
		case "hook.denied":
			return event.tool + " refused by a hook: " + event.reason;
		default:
			return "";
	}
}

function pushEvent(event) {
	const item = el("li");
	item.append(el("span", "type", "#" + event.seq + " " + event.type));
	const text = describe(event);
	if (text !== "") item.append(el("span", "meta", text));
	events.append(item);
	while (events.children.length > 300) events.firstElementChild.remove();
	events.scrollTop = events.scrollHeight;
}

function setUsage(result) {
	usage.replaceChildren();
	const rows = [
		["session", result.sessionId.slice(0, 8)],
		["stop", result.stopReason + (result.error === undefined ? "" : " - " + result.error)],
		["tokens", result.usage.totalTokens + " (in " + result.usage.input + ", out " + result.usage.output + ")"],
		["cache", "read " + result.usage.cacheRead + ", write " + result.usage.cacheWrite],
		["cost", "$" + result.usage.cost.total.toFixed(4)],
		["permission", result.permissionMode],
		["model", state.model],
		["compactions", String(result.compactions)],
	];
	for (const [key, value] of rows) {
		usage.append(el("dt", null, key));
		usage.append(el("dd", null, value));
	}
}

function renderSessions(found) {
	sessions.replaceChildren();
	for (const session of found) {
		const item = el("li");
		const button = el("button", session.id === state.sessionId ? "current" : undefined);
		button.type = "button";
		button.append(el("span", "title", session.title === undefined ? "(untitled)" : session.title));
		button.append(
			el("span", "meta", session.id.slice(0, 8) + " - " + session.messages + " msgs - " + new Date(session.updatedAt).toLocaleString()),
		);
		button.addEventListener("click", () => {
			void openSession(session.id);
		});
		item.append(button);
		sessions.append(item);
	}
}

async function refreshSessions() {
	renderSessions(await api("/api/sessions"));
}

async function openSession(id) {
	try {
		const session = await api("/api/sessions/" + encodeURIComponent(id));
		state.sessionId = session.id;
		renderTranscript(session.messages);
		events.replaceChildren();
		for (const event of await api("/api/sessions/" + encodeURIComponent(id) + "/events")) pushEvent(event);
		setStatus("idle");
		await refreshSessions();
	} catch (error) {
		setStatus(error.message, "error");
	}
}

function askApproval(request) {
	const card = el("div", "approval");
	card.append(el("div", null, "Allow " + request.tool + " (" + request.effect + ") in " + request.mode + " mode?"));
	card.append(el("pre", "tool-args", JSON.stringify(request.params === undefined ? {} : request.params, null, 2)));
	const actions = el("div", "actions");
	for (const decision of ["allow", "deny"]) {
		const button = el("button", null, decision);
		button.type = "button";
		button.addEventListener("click", async () => {
			card.remove();
			try {
				await api("/api/approvals/" + encodeURIComponent(request.id), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ decision }),
				});
			} catch (error) {
				setStatus(error.message, "error");
			}
		});
		actions.append(button);
	}
	card.append(actions);
	approvals.append(card);
	scrollToEnd();
}

function onRunEvent(name, data) {
	if (name === "text") {
		let live = transcript.querySelector(".bubble.live");
		if (live === null) {
			live = bubble("assistant", "");
			live.classList.add("live");
			transcript.append(live);
		}
		live.querySelector(".text").textContent += data.delta;
		scrollToEnd();
		return;
	}
	if (name === "tool") {
		if (data.phase === "start") {
			const block = toolBlock(data.toolName, data.args);
			block.node.dataset.callId = data.toolCallId;
			transcript.append(block.node);
			scrollToEnd();
			return;
		}
		const open = transcript.querySelector('[data-call-id="' + data.toolCallId + '"]');
		if (open !== null) {
			const output = open.querySelector(".tool-output");
			const block = { node: open, output };
			fillTool(block, data.result, data.isError);
		}
		return;
	}
	if (name === "domain") {
		pushEvent(data);
		return;
	}
	if (name === "approval") {
		askApproval(data);
		return;
	}
	if (name === "result") {
		state.sessionId = data.sessionId;
		setUsage(data);
		return;
	}
	if (name === "error") {
		transcript.append(bubble("error", data.message));
		setStatus(data.message, "error");
	}
}

function handleFrame(frame) {
	let name = "message";
	let payload = "";
	for (const line of frame.split("\\n")) {
		if (line.startsWith("event:")) name = line.slice(6).trim();
		else if (line.startsWith("data:")) payload += line.slice(5).trim();
	}
	if (payload === "") return;
	onRunEvent(name, JSON.parse(payload));
}

async function streamRun(body) {
	const response = await fetch("/api/run", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
		signal: state.controller.signal,
	});
	if (!response.ok) {
		const failure = await response.json().catch(() => ({}));
		throw new Error(failure.error === undefined ? response.status + " " + response.statusText : failure.error);
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		buffer += decoder.decode(chunk.value, { stream: true });
		let index = buffer.indexOf("\\n\\n");
		while (index !== -1) {
			handleFrame(buffer.slice(0, index));
			buffer = buffer.slice(index + 2);
			index = buffer.indexOf("\\n\\n");
		}
	}
}

async function sendPrompt(text) {
	if (state.running || text.trim() === "") return;
	state.running = true;
	state.controller = new AbortController();
	transcript.append(bubble("user", text));
	transcript.querySelectorAll(".bubble.live").forEach((live) => live.classList.remove("live"));
	promptBox.value = "";
	node("send").disabled = true;
	node("stop").hidden = false;
	setStatus("running", "running");
	try {
		await streamRun({
			prompt: text,
			model: state.model,
			permissionMode: state.permission,
			...(state.sessionId === null ? {} : { resume: state.sessionId }),
		});
		setStatus("idle");
	} catch (error) {
		if (error.name !== "AbortError") {
			transcript.append(bubble("error", error.message));
			setStatus(error.message, "error");
		} else {
			setStatus("stopped");
		}
	} finally {
		state.running = false;
		state.controller = null;
		node("send").disabled = false;
		node("stop").hidden = true;
		approvals.replaceChildren();
		if (state.sessionId !== null) {
			await openSession(state.sessionId);
		}
		await refreshSessions();
	}
}

async function start() {
	try {
		const info = await api("/api/state");
		node("cwd").textContent = info.cwd;
		state.model = info.model;
		state.permission = info.permissionMode;
		node("model").value = info.model;
		const select = node("permission");
		for (const mode of info.permissionModes) {
			const option = el("option", null, mode);
			option.value = mode;
			select.append(option);
		}
		select.value = info.permissionMode;
		select.addEventListener("change", () => {
			state.permission = select.value;
		});
		node("model").addEventListener("input", () => {
			state.model = node("model").value;
		});
		renderSessions(info.sessions);
	} catch (error) {
		setStatus(error.message, "error");
	}
}

node("composer").addEventListener("submit", (event) => {
	event.preventDefault();
	void sendPrompt(promptBox.value);
});

promptBox.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.shiftKey) {
		event.preventDefault();
		void sendPrompt(promptBox.value);
	}
});

node("stop").addEventListener("click", () => {
	if (state.controller !== null) state.controller.abort();
});

node("new-session").addEventListener("click", () => {
	if (state.running) return;
	state.sessionId = null;
	transcript.replaceChildren();
	events.replaceChildren();
	usage.replaceChildren();
	approvals.replaceChildren();
	setStatus("new session");
	void refreshSessions();
});

void start();
`;
