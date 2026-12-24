/**
 * What a run may read from the web: one page by URL, and a search behind an endpoint the project
 * names. A fetch is a read, so a read-only run may research; it is also the one tool that leaves
 * the machine, so every hop is checked: only http and https, no private or loopback host unless a
 * run opts in, a byte cap on the body, and a timeout on the whole thing.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** A page that cannot be fetched, or a search that cannot be made. */
export class WebError extends Error {}

export interface FetchOptions {
	/** The fetch to use. Default: the global one. */
	fetch?: typeof globalThis.fetch;
	/** Let a fetch reach a loopback, link-local or private host. Default: off. */
	allowPrivate?: boolean;
	/** Bytes one page may return; the rest is cut. Default: 2 MB. */
	maxBytes?: number;
	/** Milliseconds one page may take, redirects included. Default: 30000. */
	timeoutMs?: number;
	/** How many redirects to follow. Default: 5. */
	maxRedirects?: number;
	/** Return the body as it arrived, without reducing HTML to text. Default: off. */
	raw?: boolean;
	/** Sent as `user-agent`. */
	userAgent?: string;
	/** Cancels the fetch from outside. */
	signal?: AbortSignal;
}

export interface FetchedPage {
	/** Where the page ended up, after redirects. */
	url: string;
	status: number;
	contentType: string;
	/** The page as text: HTML is reduced to what a reader would see, JSON is indented. */
	text: string;
	/** True when the body was cut at `maxBytes`. */
	truncated: boolean;
	bytes: number;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_REDIRECTS = 5;
const USER_AGENT = "anvil-web/0.1 (+https://github.com/RickFang666/anvil)";

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	copy: "©",
	reg: "®",
	trade: "™",
	hellip: "…",
	mdash: "—",
	ndash: "–",
	lsquo: "‘",
	rsquo: "’",
	ldquo: "“",
	rdquo: "”",
	laquo: "«",
	raquo: "»",
	middot: "·",
	bull: "•",
	dagger: "†",
	deg: "°",
	plusmn: "±",
	times: "×",
	frac12: "½",
	sup2: "²",
	sup3: "³",
	micro: "µ",
	sect: "§",
	para: "¶",
	euro: "€",
	pound: "£",
	yen: "¥",
	larr: "←",
	uarr: "↑",
	rarr: "→",
	darr: "↓",
	harr: "↔",
	ne: "≠",
	le: "≤",
	ge: "≥",
};

function decodeEntity(name: string): string | undefined {
	if (name.startsWith("#")) {
		const code = name.startsWith("#x") || name.startsWith("#X") ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
		if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return undefined;
		return String.fromCodePoint(code);
	}
	return NAMED_ENTITIES[name.toLowerCase()];
}

/** What a reader would see on an HTML page: no scripts, no styles, no markup, entities decoded. */
export function htmlToText(html: string): string {
	const stripped = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
		.replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/pre|\/blockquote)\b[^>]*>/gi, "\n")
		.replace(/<[^>]*>/g, " ");
	const decoded = stripped.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (whole, name: string) => decodeEntity(name) ?? whole);
	return decoded
		.split("\n")
		.map((line) => line.replace(/[ \t ]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** Whether an IP address is one a fetch must not reach without opting in. */
export function isPrivateAddress(address: string): boolean {
	const version = isIP(address);
	if (version === 4) {
		const [a, b] = address.split(".").map((part) => Number(part));
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 192 && b === 0) return true;
		if (a === 198 && (b === 18 || b === 19)) return true;
		if (a >= 224) return true;
		return false;
	}
	if (version !== 6) return true;
	const plain = address.toLowerCase().split("%")[0] ?? "";
	if (plain === "::" || plain === "::1") return true;
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(plain);
	if (mapped?.[1] !== undefined) return isPrivateAddress(mapped[1]);
	const first = Number.parseInt(plain.split(":")[0] ?? "0", 16);
	if (Number.isNaN(first)) return true;
	if ((first & 0xfe00) === 0xfc00) return true;
	if ((first & 0xffc0) === 0xfe80) return true;
	if ((first & 0xff00) === 0xff00) return true;
	if ((first & 0xffff) === 0x2002 || (first & 0xffff) === 0x0064) return true;
	return false;
}

/** A host name no public site uses: loopback, a private suffix, or a number dressed up as a name. */
export function isPrivateHostname(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
	if (isIP(host) !== 0) return isPrivateAddress(host);
	if (/^[0-9.]+$/.test(host) || host.startsWith("0x")) return true;
	const labels = host.split(".");
	const last = labels[labels.length - 1] ?? "";
	return labels.some((label) => label.length === 0 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) || !/[a-z]/.test(last);
}

async function assertPublic(url: URL, allowPrivate: boolean): Promise<void> {
	if (allowPrivate) return;
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (isPrivateHostname(host)) throw new WebError(`${url.host} is not a public host: a fetch only reaches public hosts`);
	if (isIP(host) !== 0) return;
	let addresses: { address: string }[];
	try {
		addresses = await lookup(host, { all: true });
	} catch {
		throw new WebError(`could not resolve ${url.host}`);
	}
	const hidden = addresses.find((entry) => isPrivateAddress(entry.address));
	if (hidden !== undefined) {
		throw new WebError(`${url.host} resolves to ${hidden.address}, which is not a public address`);
	}
}

async function readCapped(response: Response, maxBytes: number): Promise<{ bytes: Buffer; truncated: boolean }> {
	const body = response.body;
	if (body === null) return { bytes: Buffer.alloc(0), truncated: false };
	const reader = body.getReader();
	const chunks: Buffer[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return { bytes: Buffer.concat(chunks), truncated: false };
		const chunk = Buffer.from(value);
		if (size + chunk.length > maxBytes) {
			chunks.push(chunk.subarray(0, maxBytes - size));
			await reader.cancel();
			return { bytes: Buffer.concat(chunks), truncated: true };
		}
		chunks.push(chunk);
		size += chunk.length;
	}
}

function toText(bytes: Buffer, contentType: string, asArrived: boolean): string {
	const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
	if (asArrived) return bytes.toString("utf8");
	if (type === "text/html" || type === "application/xhtml+xml") return htmlToText(bytes.toString("utf8"));
	const raw = bytes.toString("utf8");
	if (type === "application/json" || type.endsWith("+json")) {
		try {
			return JSON.stringify(JSON.parse(raw), null, 2);
		} catch {
			return raw;
		}
	}
	return raw;
}

/** One page, as text. Every hop of a redirect is checked the way the first one is. */
export async function fetchPage(url: string, options: FetchOptions = {}): Promise<FetchedPage> {
	const fetchFn = options.fetch ?? globalThis.fetch;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
	const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
	let current = url;
	for (let hop = 0; ; hop++) {
		let parsed: URL;
		try {
			parsed = new URL(current);
		} catch {
			throw new WebError(`${current} is not a URL`);
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			throw new WebError(`${parsed.protocol}// is not something a fetch can read: only http and https`);
		}
		await assertPublic(parsed, options.allowPrivate === true);
		const response = await fetchFn(parsed, {
			redirect: "manual",
			signal,
			headers: { "user-agent": options.userAgent ?? USER_AGENT, accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.8" },
		});
		const location = response.headers.get("location");
		if (response.status >= 300 && response.status < 400 && location !== null) {
			if (hop === maxRedirects) throw new WebError(`${url} redirects more than ${maxRedirects} times`);
			current = new URL(location, parsed).toString();
			continue;
		}
		const contentType = response.headers.get("content-type") ?? "";
		const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
		if (type !== "" && !type.startsWith("text/") && type !== "application/json" && !type.endsWith("+json") && type !== "application/xhtml+xml") {
			throw new WebError(`${parsed.host} answers with ${type}, which is not text a fetch can read`);
		}
		const { bytes, truncated } = await readCapped(response, maxBytes);
		return {
			url: parsed.toString(),
			status: response.status,
			contentType: type,
			text: toText(bytes, contentType, options.raw === true),
			truncated,
			bytes: bytes.length,
		};
	}
}
