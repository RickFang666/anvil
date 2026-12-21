/**
 * The gateway: one HTTP surface that speaks both client protocols, routes each request to an upstream
 * account in that account's own protocol, fails over between accounts, and refuses cross-provider
 * model switches until a client approves the gate.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
	AnthropicSSEEncoder,
	AnthropicStreamDecoder,
	collectCanonicalResponse,
	endpointUrl,
	fromAnthropicRequest,
	fromAnthropicResponse,
	fromOpenAIChatRequest,
	fromOpenAIChatResponse,
	OpenAIChatSSEEncoder,
	OpenAIChatStreamDecoder,
	parseSSE,
	toAnthropicRequest,
	toAnthropicResponse,
	toOpenAIChatRequest,
	toOpenAIChatResponse,
	WireFormatError,
	type CanonicalRequest,
	type CanonicalResponse,
	type CanonicalStreamEvent,
} from "@anvil/llm";
import type { ModelRef, ModelSwitchGate, RouteDecision, WireProtocol } from "@anvil/protocol";
import type { GatewayAccount } from "./accounts.ts";
import { GatewayState } from "./state.ts";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Upstream statuses worth trying another account for. */
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export interface GatewayOptions {
	accounts: GatewayAccount[];
	state?: GatewayState;
	/** Defaults to `globalThis.fetch`. */
	fetch?: typeof globalThis.fetch;
	logger?: (message: string) => void;
}

export interface StartGatewayOptions extends GatewayOptions {
	port: number;
	host?: string;
}

function header(req: IncomingMessage, name: string): string | undefined {
	const value = req.headers[name];
	return Array.isArray(value) ? value[0] : value;
}

function json(res: ServerResponse, status: number, body: unknown): void {
	const payload = JSON.stringify(body);
	res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
	res.end(payload);
}

function protocolError(res: ServerResponse, protocol: WireProtocol | undefined, status: number, message: string): void {
	const type = status === 400 ? "invalid_request_error" : "api_error";
	json(
		res,
		status,
		protocol === "anthropic-messages"
			? { type: "error", error: { type, message } }
			: { error: { message, type } },
	);
}

function modelsPayload(accounts: readonly GatewayAccount[]): unknown {
	const owners = new Map<string, string>();
	for (const account of accounts) {
		for (const model of account.models) if (!owners.has(model)) owners.set(model, account.provider);
	}
	return {
		object: "list",
		data: [...owners].map(([id, ownedBy]) => ({ id, object: "model", created: 0, owned_by: ownedBy })),
	};
}

async function readJson(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = chunk as Buffer;
		size += buffer.byteLength;
		if (size > MAX_BODY_BYTES) throw new WireFormatError("request body is too large");
		chunks.push(buffer);
	}
	const text = Buffer.concat(chunks).toString("utf8");
	if (text.trim().length === 0) throw new WireFormatError("request body is empty");
	try {
		return JSON.parse(text);
	} catch {
		throw new WireFormatError("request body is not JSON");
	}
}

function upstreamUrl(account: GatewayAccount): string {
	return endpointUrl(account.baseUrl, account.protocol === "anthropic-messages" ? "messages" : "chat/completions");
}

function upstreamHeaders(account: GatewayAccount, stream: boolean): Record<string, string> {
	return {
		"content-type": "application/json",
		accept: stream ? "text/event-stream" : "application/json",
		...(account.protocol === "anthropic-messages"
			? { "anthropic-version": "2023-06-01", "x-api-key": account.apiKey }
			: { authorization: `Bearer ${account.apiKey}` }),
	};
}

function buildUpstreamBody(protocol: WireProtocol, request: CanonicalRequest): unknown {
	return protocol === "anthropic-messages" ? toAnthropicRequest(request) : toOpenAIChatRequest(request);
}

function decodeUpstream(protocol: WireProtocol): { push: (frame: { data: string; event?: string }) => CanonicalStreamEvent[]; flush: () => CanonicalStreamEvent[] } {
	return protocol === "anthropic-messages" ? new AnthropicStreamDecoder() : new OpenAIChatStreamDecoder();
}

function encodeClient(protocol: WireProtocol): { encode: (event: CanonicalStreamEvent) => string } {
	return protocol === "anthropic-messages" ? new AnthropicSSEEncoder() : new OpenAIChatSSEEncoder();
}

function fromUpstreamResponse(protocol: WireProtocol, body: unknown): CanonicalResponse {
	return protocol === "anthropic-messages" ? fromAnthropicResponse(body) : fromOpenAIChatResponse(body);
}

function toClientResponse(protocol: WireProtocol, response: CanonicalResponse): unknown {
	return protocol === "anthropic-messages" ? toAnthropicResponse(response) : toOpenAIChatResponse(response);
}

async function pipeStream(
	res: ServerResponse,
	upstream: Response,
	upstreamProtocol: WireProtocol,
	clientProtocol: WireProtocol,
): Promise<void> {
	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	if (upstream.body === null) {
		res.end();
		return;
	}
	const decoder = decodeUpstream(upstreamProtocol);
	const encoder = encodeClient(clientProtocol);
	const write = (event: CanonicalStreamEvent): void => {
		if (res.writableEnded) return;
		const frame = encoder.encode(event);
		if (frame.length > 0) res.write(frame);
	};
	for await (const frame of parseSSE(upstream.body)) {
		for (const event of decoder.push(frame)) write(event);
	}
	for (const event of decoder.flush()) write(event);
	res.end();
}

async function pipeJson(
	res: ServerResponse,
	upstream: Response,
	upstreamProtocol: WireProtocol,
	clientProtocol: WireProtocol,
): Promise<void> {
	const text = await upstream.text();
	let canonical: CanonicalResponse;
	try {
		canonical = fromUpstreamResponse(upstreamProtocol, JSON.parse(text));
	} catch {
		protocolError(res, clientProtocol, 502, `upstream returned invalid JSON: ${text.slice(0, 500)}`);
		return;
	}
	if (canonical.error !== undefined) {
		protocolError(res, clientProtocol, 502, canonical.error);
		return;
	}
	json(res, 200, toClientResponse(clientProtocol, canonical));
}

export function createGatewayHandler(options: GatewayOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
	const { accounts } = options;
	const state = options.state ?? new GatewayState();
	const fetchFn = options.fetch ?? globalThis.fetch;
	const log = options.logger ?? (() => {});

	return async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", "http://gateway.local");
			if (req.method === "GET" && url.pathname === "/health") {
				json(res, 200, { ok: true });
				return;
			}
			if (req.method === "GET" && url.pathname === "/v1/models") {
				json(res, 200, modelsPayload(accounts));
				return;
			}
			const clientProtocol: WireProtocol | undefined =
				url.pathname === "/v1/messages"
					? "anthropic-messages"
					: url.pathname === "/v1/chat/completions"
						? "openai-chat-completions"
						: undefined;
			if (req.method !== "POST" || clientProtocol === undefined) {
				protocolError(res, clientProtocol, 404, `no route for ${req.method} ${url.pathname}`);
				return;
			}

			let body: unknown;
			let canonical: CanonicalRequest;
			try {
				body = await readJson(req);
				canonical =
					clientProtocol === "anthropic-messages"
						? fromAnthropicRequest(body)
						: fromOpenAIChatRequest(body);
			} catch (error) {
				protocolError(res, clientProtocol, error instanceof WireFormatError ? 400 : 500, String(error instanceof Error ? error.message : error));
				return;
			}

			const candidates = accounts.filter((account) => account.models.includes(canonical.model));
			if (candidates.length === 0) {
				protocolError(res, clientProtocol, 404, `model ${canonical.model} is not served by this gateway`);
				return;
			}

			const sessionId = header(req, "x-anvil-session");
			let allowed = candidates;
			let reason = "primary";
			if (sessionId !== undefined) {
				const current = state.session(sessionId);
				if (current !== undefined) {
					const approval = header(req, "x-anvil-gate-approval");
					const approved = approval === undefined ? undefined : state.approve(sessionId, approval);
					const sameProvider = candidates.filter((account) => account.provider === current.provider);
					if (approved !== undefined) {
						reason = `approved-switch:${approval}`;
					} else if (sameProvider.length > 0) {
						allowed = sameProvider;
						reason = "sticky";
					} else {
						const target = candidates[0];
						const gate = state.createGate(
							sessionId,
							current,
							{ provider: target.provider, model: canonical.model },
							header(req, "x-anvil-switch-diff") ?? "",
							header(req, "x-anvil-switch-tests"),
						);
						log(`gate ${gate.gateId}: ${current.provider}/${current.model} -> ${gate.to.provider}/${gate.to.model} needs approval`);
						res.setHeader("x-anvil-gate-id", gate.gateId);
						json(res, 409, {
							error: {
								type: "model_switch_gate",
								message: `switching from ${current.provider}/${current.model} to ${gate.to.provider}/${gate.to.model} needs approval`,
								gate,
							},
						});
						return;
					}
				}
			}

			let lastError: { status: number; message: string } | undefined;
			for (const [index, account] of allowed.entries()) {
				const decision: RouteDecision = {
					accountId: account.id,
					provider: account.provider,
					model: canonical.model,
					protocol: account.protocol,
					reason: index === 0 ? reason : `failover:${lastError?.status ?? "error"}`,
					attempt: index + 1,
				};
				log(`route ${decision.accountId} via ${decision.protocol} (${decision.reason})`);
				let upstream: Response;
				try {
					upstream = await fetchFn(upstreamUrl(account), {
						method: "POST",
						headers: upstreamHeaders(account, canonical.stream),
						body: JSON.stringify(buildUpstreamBody(account.protocol, canonical)),
					});
				} catch (error) {
					lastError = {
						status: 502,
						message: `upstream ${account.id} is unreachable: ${error instanceof Error ? error.message : String(error)}`,
					};
					log(`failover from ${account.id}: ${lastError.message}`);
					continue;
				}
				if (!upstream.ok) {
					const text = await upstream.text().catch(() => "");
					lastError = { status: upstream.status, message: text.slice(0, 2000) || upstream.statusText };
					log(`failover from ${account.id}: HTTP ${upstream.status}`);
					if (RETRYABLE_STATUSES.has(upstream.status)) continue;
					break;
				}
				if (sessionId !== undefined) {
					const model: ModelRef = { provider: account.provider, model: canonical.model };
					state.record(sessionId, model);
				}
				res.setHeader("x-anvil-account", decision.accountId);
				res.setHeader("x-anvil-route-reason", decision.reason);
				if (canonical.stream) {
					await pipeStream(res, upstream, account.protocol, clientProtocol);
				} else {
					await pipeJson(res, upstream, account.protocol, clientProtocol);
				}
				return;
			}
			protocolError(res, clientProtocol, lastError?.status ?? 502, lastError?.message ?? "no upstream account available");
		} catch (error) {
			if (!res.headersSent) {
				protocolError(res, undefined, 500, error instanceof Error ? error.message : String(error));
				return;
			}
			res.end();
		}
	};
}

export async function startGateway(options: StartGatewayOptions): Promise<{ server: Server; url: string }> {
	const handler = createGatewayHandler(options);
	const host = options.host ?? "127.0.0.1";
	const server = createServer((req, res) => {
		void handler(req, res).catch(() => {
			if (!res.writableEnded) res.end();
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, host, () => resolve());
	});
	const address = server.address();
	const port = typeof address === "object" && address !== null ? address.port : options.port;
	return { server, url: `http://${host}:${port}` };
}

/** Re-exported so callers can build gate bodies without importing the protocol package. */
export type { ModelSwitchGate };
