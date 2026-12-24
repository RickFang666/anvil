/**
 * A stand-in language server for the tests: it speaks LSP on stdio, answers the handshake, and
 * publishes one diagnostic for every line that carries a marker word.
 *
 *   FAKE_LSP_HANG=1      never publishes diagnostics
 *   FAKE_LSP_CRASH=1     exits as soon as it is started
 *   FAKE_LSP_DELAY_MS=n  waits before publishing
 */

if (process.env.FAKE_LSP_CRASH === "1") process.exit(3);

const hang = process.env.FAKE_LSP_HANG === "1";
const delay = Number(process.env.FAKE_LSP_DELAY_MS ?? "0");

function frame(message) {
	const body = Buffer.from(JSON.stringify(message), "utf-8");
	return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
}

function send(message) {
	process.stdout.write(frame(message));
}

function diagnosticsOf(text) {
	const diagnostics = [];
	text.split(/\r?\n/).forEach((line, index) => {
		const marker = line.includes("boom") ? { severity: 1, word: "boom" } : line.includes("warn") ? { severity: 2, word: "warn" } : undefined;
		if (marker === undefined) return;
		const character = line.indexOf(marker.word);
		diagnostics.push({
			range: {
				start: { line: index, character },
				end: { line: index, character: character + marker.word.length },
			},
			severity: marker.severity,
			code: `FAKE${index + 1}`,
			source: "fake",
			message: `fake ${marker.severity === 1 ? "error" : "warning"} on line ${index + 1}`,
		});
	});
	return diagnostics;
}

function handle(message) {
	if (typeof message !== "object" || message === null) return;
	const { id, method, params } = message;
	if (method === "initialize") {
		send({
			jsonrpc: "2.0",
			id,
			result: { capabilities: { textDocumentSync: 1 }, serverInfo: { name: "fake-lsp", version: "1.2.3" } },
		});
		return;
	}
	if (method === "shutdown") {
		send({ jsonrpc: "2.0", id, result: null });
		return;
	}
	if (method === "exit") {
		process.exit(0);
	}
	if (method === "textDocument/didOpen" && !hang) {
		const document = params?.textDocument ?? {};
		const publish = () => {
			send({
				jsonrpc: "2.0",
				method: "textDocument/publishDiagnostics",
				params: { uri: document.uri, diagnostics: diagnosticsOf(String(document.text ?? "")) },
			});
		};
		if (delay > 0) setTimeout(publish, delay);
		else publish();
	}
}

let buffer = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
	buffer = Buffer.concat([buffer, chunk]);
	for (;;) {
		const headerEnd = buffer.indexOf("\r\n\r\n");
		if (headerEnd < 0) return;
		const header = buffer.subarray(0, headerEnd).toString("ascii");
		const size = Number(/content-length:\s*(\d+)/i.exec(header)?.[1] ?? "0");
		const start = headerEnd + 4;
		if (buffer.length < start + size) return;
		const body = buffer.subarray(start, start + size).toString("utf-8");
		buffer = buffer.subarray(start + size);
		try {
			handle(JSON.parse(body));
		} catch {
			// A message this stand-in does not understand is ignored.
		}
	}
});
