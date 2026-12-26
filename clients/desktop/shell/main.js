const { invoke } = window.__TAURI__.core;

const form = document.getElementById("connect");
const server = document.getElementById("server");
const token = document.getElementById("token");
const said = document.getElementById("said");

async function connect(base, typed) {
	const clean = (base ?? server.value).trim().replace(/\/+$/, "");
	if (!/^https?:\/\//.test(clean)) {
		said.textContent = "an address starts with http:// or https://";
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

// Start goes straight in: the server used last when it still answers, else a local one at 127.0.0.1:8788
// (the window starts `anvil ui` itself when the command is installed). Only when neither answers does
// the connect form wait for an address.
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
		const local = await invoke("local_server");
		if (local !== null) {
			server.value = local;
			await connect(local, "");
			return;
		}
	} catch {
		// Fall through to the form.
	}
	if (server.value.trim() === "") server.value = "http://127.0.0.1:8788";
	said.textContent = "No server answered. Start one with `anvil ui`, or give the address of a running one.";
	server.focus();
}

void start();

form.addEventListener("submit", (event) => {
	event.preventDefault();
	void connect();
});
