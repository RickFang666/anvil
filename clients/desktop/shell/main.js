const { invoke } = window.__TAURI__.core;

const form = document.getElementById("connect");
const server = document.getElementById("server");
const token = document.getElementById("token");
const said = document.getElementById("said");

async function connect() {
	const base = server.value.trim().replace(/\/+$/, "");
	if (!/^https?:\/\//.test(base)) {
		said.textContent = "an address starts with http:// or https://";
		return;
	}
	const typed = token.value.trim();
	const saved = { server: base, token: typed.length > 0 ? typed : null };
	try {
		await invoke("save_connection", saved);
	} catch (error) {
		said.textContent = String(error);
		return;
	}
	const url = new URL(`${base}/app/`);
	if (saved.token !== null) url.searchParams.set("token", saved.token);
	window.location.href = url.toString();
}

invoke("read_connection")
	.then((saved) => {
		if (saved !== null) {
			server.value = saved.server;
			token.value = saved.token ?? "";
		}
		server.focus();
	})
	.catch((error) => {
		said.textContent = String(error);
	});

form.addEventListener("submit", (event) => {
	event.preventDefault();
	void connect();
});
