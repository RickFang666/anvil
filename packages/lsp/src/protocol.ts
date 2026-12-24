/**
 * The parts of LSP this client speaks: JSON-RPC 2.0 framed with `Content-Length` headers on stdio,
 * the handshake, and the `textDocument/publishDiagnostics` notification diagnostics arrive in.
 * Every field name follows the 3.17 specification.
 */

import { extname } from "node:path";
import { pathToFileURL } from "node:url";

export const LSP_PROTOCOL_VERSION = "3.17.0";

export interface LspPosition {
	/** Zero-based line. */
	line: number;
	/** Zero-based UTF-16 offset in the line. */
	character: number;
}

export interface LspRange {
	start: LspPosition;
	end: LspPosition;
}

export type LspSeverity = "error" | "warning" | "information" | "hint";

export interface LspDiagnostic {
	range: LspRange;
	severity: LspSeverity;
	message: string;
	source?: string;
	code?: string | number;
}

const SEVERITIES: Record<string, LspSeverity> = {
	"1": "error",
	"2": "warning",
	"3": "information",
	"4": "hint",
};

const LANGUAGES: Record<string, string> = {
	".ts": "typescript",
	".tsx": "typescriptreact",
	".mts": "typescript",
	".cts": "typescript",
	".js": "javascript",
	".jsx": "javascriptreact",
	".mjs": "javascript",
	".cjs": "javascript",
	".py": "python",
	".pyi": "python",
	".go": "go",
	".rs": "rust",
	".java": "java",
	".kt": "kotlin",
	".rb": "ruby",
	".php": "php",
	".cs": "csharp",
	".c": "c",
	".h": "c",
	".cc": "cpp",
	".cpp": "cpp",
	".hpp": "cpp",
	".swift": "swift",
	".sh": "shellscript",
	".json": "json",
	".jsonc": "jsonc",
	".yaml": "yaml",
	".yml": "yaml",
	".toml": "toml",
	".md": "markdown",
	".css": "css",
	".scss": "scss",
	".html": "html",
	".sql": "sql",
	".lua": "lua",
	".zig": "zig",
};

/** The `file://` URI a server knows a path by. */
export function uriOf(path: string): string {
	return pathToFileURL(path).href;
}

/** The language id a document is opened under; a server that does not know it says nothing. */
export function languageIdOf(path: string): string {
	return LANGUAGES[extname(path).toLowerCase()] ?? "plaintext";
}

/** What a server said about one document. */
export function parseDiagnostics(value: unknown): LspDiagnostic[] {
	if (!Array.isArray(value)) return [];
	const diagnostics: LspDiagnostic[] = [];
	for (const entry of value) {
		if (typeof entry !== "object" || entry === null) continue;
		const record = entry as Record<string, unknown>;
		if (typeof record.message !== "string") continue;
		const range = parseRange(record.range);
		if (range === undefined) continue;
		const severity = SEVERITIES[String(record.severity)] ?? "error";
		const diagnostic: LspDiagnostic = { range, severity, message: record.message };
		if (typeof record.source === "string") diagnostic.source = record.source;
		if (typeof record.code === "string" || typeof record.code === "number") diagnostic.code = record.code;
		diagnostics.push(diagnostic);
	}
	return diagnostics;
}

function parsePosition(value: unknown): LspPosition | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	if (typeof record.line !== "number" || typeof record.character !== "number") return undefined;
	return { line: record.line, character: record.character };
}

function parseRange(value: unknown): LspRange | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	const start = parsePosition(record.start);
	const end = parsePosition(record.end);
	if (start === undefined || end === undefined) return undefined;
	return { start, end };
}

/** One JSON-RPC message as LSP wants it on the wire: a byte count, a blank line, then the JSON. */
export function frame(message: unknown): Buffer {
	const body = Buffer.from(JSON.stringify(message), "utf-8");
	return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
}

/** Splits the bytes of a stream into JSON-RPC messages, keeping what is still incomplete. */
export class MessageReader {
	private buffer: Buffer = Buffer.alloc(0);

	/** The messages `chunk` completed, in order. */
	push(chunk: Buffer): unknown[] {
		this.buffer = Buffer.concat([this.buffer, chunk]);
		const messages: unknown[] = [];
		for (;;) {
			const headerEnd = this.buffer.indexOf("\r\n\r\n");
			if (headerEnd < 0) return messages;
			const header = this.buffer.subarray(0, headerEnd).toString("ascii");
			const length = /content-length:\s*(\d+)/i.exec(header)?.[1];
			if (length === undefined) throw new Error(`a message header without a Content-Length: ${header}`);
			const size = Number(length);
			const start = headerEnd + 4;
			if (this.buffer.length < start + size) return messages;
			const body = this.buffer.subarray(start, start + size).toString("utf-8");
			this.buffer = this.buffer.subarray(start + size);
			messages.push(JSON.parse(body));
		}
	}
}
