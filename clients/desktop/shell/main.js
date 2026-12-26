const { invoke } = window.__TAURI__.core;

const starting = document.getElementById("starting");
const cancelStart = document.getElementById("cancel-start");
const connectPanel = document.getElementById("connect-panel");
const connectDetail = document.getElementById("connect-detail");
const retryStart = document.getElementById("retry-start");
const advanced = document.getElementById("advanced");
const form = document.getElementById("connect");
const server = document.getElementById("server");
const token = document.getElementById("token");
const said = document.getElementById("said");

const START_TIMEOUT_MS = 30_000;
let pollTimer;
// Bumped whenever polling stops, so a poll that was already in flight knows it is stale.
let session = 0;

function stopPolling() {
	clearTimeout(pollTimer);
	session += 1;
}

function showStarting() {
	starting.hidden = false;
	connectPanel.hidden = true;
	said.textContent = "";
}

function showConnect(detail, reason) {
	starting.hidden = true;
	connectPanel.hidden = false;
	if (detail !== undefined) connectDetail.textContent = detail;
	said.textContent = reason ?? "";
	if (server.value.trim() === "") server.value = "http://127.0.0.1:8788";
	server.focus();
}

async function connect(base, typed) {
	const clean = (base ?? server.value).trim().replace(/\/+$/, "");
	if (!/^https?:\/\//.test(clean)) {
		said.textContent = "An address starts with http:// or https://";
		return;
	}
	const value = (typed ?? token.value).trim();
	const saved = { server: clean, token: value.length > 0 ? value : null };
	try {
		await invoke("save_connection", saved);
	} catch (error) {
		said.textContent = String(error);
		return;
	}
	const url = new URL(`${clean}/app/`);
	if (saved.token !== null) url.searchParams.set("token", saved.token);
	window.location.href = url.toString();
}

// Polls the window's startup state until the local server answers, it fails, or the wait runs out.
async function poll(deadline, ticket) {
	if (ticket !== session) return;
	let status;
	try {
		status = await invoke("local_server_status");
	} catch (error) {
		status = { state: "failed", reason: String(error) };
	}
	if (ticket !== session) return;
	if (status.state === "ready" && status.url) {
		await connect(status.url, "");
		return;
	}
	if (status.state === "failed") {
		showConnect("The local server could not start.", status.reason ?? "");
		return;
	}
	if (Date.now() > deadline) {
		showConnect(
			"The local server did not answer in time.",
			"Check that `anvil` runs on this machine, or connect to a server that is already running below.",
		);
		return;
	}
	pollTimer = setTimeout(() => void poll(deadline, ticket), 400);
}

async function startLocal() {
	showStarting();
	stopPolling();
	const ticket = session;
	const deadline = Date.now() + START_TIMEOUT_MS;
	try {
		const status = await invoke("start_local_server");
		if (ticket !== session) return;
		if (status.state === "ready" && status.url) {
			await connect(status.url, "");
			return;
		}
		if (status.state === "failed") {
			showConnect("The local server could not start.", status.reason ?? "");
			return;
		}
	} catch (error) {
		if (ticket !== session) return;
		showConnect("The local server could not start.", String(error));
		return;
	}
	pollTimer = setTimeout(() => void poll(deadline, ticket), 400);
}

// Start goes straight in when it can: the server used last while it still answers, else a local one
// on 127.0.0.1:8788 (the window starts `anvil ui` itself). The connect form only appears when no
// server can be reached, with the reason and a retry.
async function start() {
	try {
		const saved = await invoke("read_connection");
		if (saved !== null) {
			server.value = saved.server;
			token.value = saved.token ?? "";
			if (await invoke("server_answers", { url: saved.server })) {
				await connect(saved.server, saved.token ?? "");
				return;
			}
		}
	} catch (error) {
		said.textContent = String(error);
	}
	try {
		const status = await invoke("local_server_status");
		if (status.state === "ready" && status.url) {
			await connect(status.url, "");
			return;
		}
	} catch {
		// Fall through to starting one.
	}
	await startLocal();
}

void start();

cancelStart.addEventListener("click", () => {
	stopPolling();
	showConnect("Connect to an Anvil server that is already running.", "");
	advanced.open = true;
});

retryStart.addEventListener("click", () => {
	void startLocal();
});

form.addEventListener("submit", (event) => {
	event.preventDefault();
	void connect();
});
