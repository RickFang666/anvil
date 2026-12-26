/**
 * The gateway: one HTTP surface that speaks both client protocols, routes each request to an upstream
 * account in that account's own protocol, fails over between accounts, refuses cross-provider model
 * switches until a client approves the gate, and counts what every attempt spent.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
	authHeaders,
	retryAfterMs,
	upstreamAdapter,
	WireFormatError,
	wireAdapter,
	withProviderOptions,
	type CanonicalRequest,
	type CanonicalResponse,
	type CanonicalStreamEvent,
	type CanonicalUsage,
} from "@anvil-agent/llm";
import type { ModelSwitchGate, RouteDecision, UpstreamProtocol, WireProtocol } from "@anvil-agent/protocol";
import { upstreamModel, type GatewayAccount, type GatewayGroups, type GatewayGroupTarget } from "./accounts.ts";
import { AccountPool, type PoolSnapshot, type RouteStrategy } from "./pool.ts";
import { QuotaLedger, type QuotaState } from "./quota.ts";
import { GatewayState } from "./state.ts";
import { openTokenStore, TokenStore, type TokenSnapshot } from "./tokens.ts";
import { openUsageFile, type UsageFile } from "./usage-file.ts";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Upstream statuses worth trying another account for. */
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
/** Upstream statuses that mean the key itself is refused, so a new one may help. */
const AUTH_STATUSES = new Set([401, 403]);
/** A Gemini client names the model and the mode in the path: `/v1beta/models/<model>:generateContent`. */
const GEMINI_ROUTE = /^\/v1(?:beta)?\/models\/([^:]+):(generateContent|streamGenerateContent)$/;
/** The prefix a client uses to ask for a routing group instead of a model. */
const GROUP_PREFIX = "group/";

/** What `GET /pool` answers: the pool itself, what may be said about each account's key, its quota and its groups. */
export interface PoolView extends PoolSnapshot {
	tokens: TokenSnapshot[];
	quotas: QuotaState[];
	/** The routing groups the gateway serves, each with its targets in the order they are tried. */
	groups: { name: string; targets: GatewayGroupTarget[] }[];
}

export interface GatewayOptions {
	accounts: GatewayAccount[];
	/** Routing groups a client asks for as `group/<name>`. Default: none. */
	groups?: GatewayGroups;
	state?: GatewayState;
	/** Defaults to `globalThis.fetch`. */
	fetch?: typeof globalThis.fetch;
	logger?: (message: string) => void;
	/** How the pool picks the account a request tries first. Default: `order`, the order of the accounts. */
	strategy?: RouteStrategy;
	/** How long a rate limited or failing account is kept out of the way. Default: 30 seconds. */
	cooldownMs?: number;
	/** The clock the pool reads. Default: `Date.now`. */
	now?: () => number;
	/** The keys the accounts send upstream, and the commands that mint fresh ones. Default: one of its own. */
	tokens?: TokenStore;
	/** What each account may spend in a window, and what it has spent. Default: one built from the accounts. */
	quotas?: QuotaLedger;
	/**
	 * Whether to count the state's usage ledger into this handler's quota ledger. Default: true.
	 * `startGateway` turns it off for a handler it rebuilds on reload, since the first handler already
	 * wired the same state to the same ledger and counting twice would spend a quota twice.
	 */
	observeUsage?: boolean;
}

export interface StartGatewayOptions extends GatewayOptions {
	port: number;
	host?: string;
	/**
	 * Keep the usage ledger in this JSONL file: what the file already holds is replayed, and every
	 * attempt from here on is appended. Needs the gateway to own its state.
	 */
	usageFile?: string;
	/**
	 * Keep the tokens of the accounts that signed in in this JSON file: what the file holds is read at
	 * start, read again for an account that has none, and rewritten whenever a token is renewed.
	 * Needs the gateway to build its own token store.
	 */
	tokensFile?: string;
	/**
	 * Re-reads the accounts after an edit; `POST /admin/reload` calls it. The gateway keeps its state
	 * and usage ledger and swaps in a handler built from what this returns; a strategy or cooldown it
	 * leaves out stays as it was. A `groups` it sets replaces the routing groups (an empty map removes
	 * them); one it leaves out entirely keeps them. Without it, `POST /admin/reload` answers 404.
	 */
	reload?: () => Promise<{
		accounts: GatewayAccount[];
		strategy?: RouteStrategy;
		cooldownMs?: number;
		groups?: GatewayGroups;
	}>;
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
	json(
		res,
		status,
		protocol === undefined
			? { error: { message, type: "api_error" } }
			: wireAdapter(protocol).errorBody(status, message),
	);
}

function modelsPayload(accounts: readonly GatewayAccount[], groups: GatewayGroups): unknown {
	const owners = new Map<string, string>();
	for (const account of accounts) {
		for (const model of account.models) if (!owners.has(model)) owners.set(model, account.provider);
		for (const alias of Object.keys(account.aliases ?? {})) if (!owners.has(alias)) owners.set(alias, account.provider);
	}
	for (const name of Object.keys(groups)) owners.set(`${GROUP_PREFIX}${name}`, "group");
	return {
		object: "list",
		data: [...owners].map(([id, ownedBy]) => ({ id, object: "model", created: 0, owned_by: ownedBy })),
	};
}

function geminiModelsPayload(accounts: readonly GatewayAccount[], groups: GatewayGroups): unknown {
	const ids = new Set<string>();
	for (const account of accounts) {
		for (const model of account.models) ids.add(model);
		for (const alias of Object.keys(account.aliases ?? {})) ids.add(alias);
	}
	for (const name of Object.keys(groups)) ids.add(`${GROUP_PREFIX}${name}`);
	return {
		models: [...ids].map((id) => ({
			name: `models/${id}`,
			displayName: id,
			supportedGenerationMethods: ["generateContent", "streamGenerateContent"],
		})),
	};
}

function decodePathSegment(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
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

function upstreamUrl(account: GatewayAccount, request: CanonicalRequest): string {
	return upstreamAdapter(account.protocol).url(account.baseUrl, request);
}

function upstreamHeaders(account: GatewayAccount, request: CanonicalRequest, key: string): Record<string, string> {
	const adapter = upstreamAdapter(account.protocol);
	return {
		"content-type": "application/json",
		accept: request.stream ? "text/event-stream" : "application/json",
		...adapter.headers(request),
		...account.headers,
		...authHeaders(account.auth ?? adapter.auth, key),
	};
}

async function pipeStream(
	res: ServerResponse,
	upstream: Response,
	upstreamProtocol: UpstreamProtocol,
	clientProtocol: WireProtocol,
	onUsage?: (usage: CanonicalUsage) => void,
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
	const encoder = wireAdapter(clientProtocol).createEncoder();
	const write = (event: CanonicalStreamEvent): void => {
		if (event.type === "usage") onUsage?.(event.usage);
		if (res.writableEnded) return;
		const frame = encoder.encode(event);
		if (frame.length > 0) res.write(frame);
	};
	for await (const event of upstreamAdapter(upstreamProtocol).stream(upstream.body)) write(event);
	res.end();
}

async function pipeJson(
	res: ServerResponse,
	upstream: Response,
	upstreamProtocol: UpstreamProtocol,
	clientProtocol: WireProtocol,
): Promise<CanonicalUsage | undefined> {
	const text = await upstream.text();
	let canonical: CanonicalResponse;
	try {
		canonical = upstreamAdapter(upstreamProtocol).parseResponse(JSON.parse(text));
	} catch {
		protocolError(res, clientProtocol, 502, `upstream returned invalid JSON: ${text.slice(0, 500)}`);
		return undefined;
	}
	if (canonical.error !== undefined) {
		protocolError(res, clientProtocol, 502, canonical.error);
		return undefined;
	}
	json(res, 200, wireAdapter(clientProtocol).buildResponse(canonical));
	return canonical.usage;
}

export function createGatewayHandler(options: GatewayOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
	const { accounts } = options;
	const groups: GatewayGroups = options.groups ?? {};
	const groupViews = (): PoolView["groups"] =>
		Object.entries(groups).map(([name, targets]) => ({
			name,
			targets: targets.map((target) => ({ account: target.account, model: target.model })),
		}));
	const state = options.state ?? new GatewayState();
	const fetchFn = options.fetch ?? globalThis.fetch;
	const log = options.logger ?? (() => {});
	const tokens = options.tokens ?? new TokenStore(accounts, { logger: log });
	const quotas = options.quotas ?? new QuotaLedger(accounts, { now: options.now });
	if (options.observeUsage !== false) state.usage.observe((record) => quotas.apply(record));
	const pool = new AccountPool(accounts, {
		strategy: options.strategy,
		cooldownMs: options.cooldownMs,
		usage: state.usage,
		quotas,
		modelOf: (account, model) => upstreamModel(account, model) ?? model,
		now: options.now,
	});
	const send = (account: GatewayAccount, request: CanonicalRequest): Promise<Response> =>
		fetchFn(upstreamUrl(account, request), {
			method: "POST",
			headers: upstreamHeaders(account, request, tokens.keyOf(account)),
			body: JSON.stringify(upstreamAdapter(account.protocol).buildBody(request)),
		});

	return async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", "http://gateway.local");
			if (req.method === "GET" && url.pathname === "/health") {
				json(res, 200, { ok: true });
				return;
			}
			if (req.method === "GET" && url.pathname === "/v1/models") {
				json(res, 200, modelsPayload(accounts, groups));
				return;
			}
			if (req.method === "GET" && url.pathname === "/v1beta/models") {
				json(res, 200, geminiModelsPayload(accounts, groups));
				return;
			}
			if (req.method === "GET" && url.pathname === "/usage") {
				json(res, 200, state.usage.snapshot());
				return;
			}
			if (req.method === "GET" && url.pathname === "/pool") {
				const view: PoolView = { ...pool.snapshot(), tokens: tokens.snapshot(), quotas: quotas.snapshot(), groups: groupViews() };
				json(res, 200, view);
				return;
			}
			if (req.method === "POST" && url.pathname === "/pool/refresh") {
				const id = url.searchParams.get("id");
				const targets = accounts.filter((account) => tokens.canRefresh(account) && (id === null || account.id === id));
				if (id !== null && targets.length === 0) {
					json(res, 404, { error: { message: `no account "${id}" in this pool can refresh a key` } });
					return;
				}
				json(res, 200, { refreshed: await Promise.all(targets.map((account) => tokens.refresh(account))) });
				return;
			}
			const gemini = GEMINI_ROUTE.exec(url.pathname);
			const clientProtocol: WireProtocol | undefined =
				url.pathname === "/v1/messages"
					? "anthropic-messages"
					: url.pathname === "/v1/chat/completions"
						? "openai-chat-completions"
						: url.pathname === "/v1/responses"
							? "openai-responses"
							: gemini !== null
								? "gemini-generate-content"
								: undefined;
			if (req.method !== "POST" || clientProtocol === undefined) {
				protocolError(res, clientProtocol, 404, `no route for ${req.method} ${url.pathname}`);
				return;
			}

			let body: unknown;
			let canonical: CanonicalRequest;
			try {
				body = await readJson(req);
				canonical = wireAdapter(clientProtocol).parseRequest(
					body,
					gemini === null
						? undefined
						: { model: decodePathSegment(gemini[1]), stream: gemini[2] === "streamGenerateContent" },
				);
			} catch (error) {
				protocolError(res, clientProtocol, error instanceof WireFormatError ? 400 : 500, String(error instanceof Error ? error.message : error));
				return;
			}

			// A name under `group/` is a routing group: an ordered failover chain across accounts,
			// providers and models. Any other name is a model the pool spreads over the accounts serving it.
			const groupName = canonical.model.startsWith(GROUP_PREFIX) ? canonical.model.slice(GROUP_PREFIX.length) : undefined;
			let chain: Array<{ account: GatewayAccount; model: string }> | undefined;
			if (groupName !== undefined) {
				const targets = Object.hasOwn(groups, groupName) ? groups[groupName] : undefined;
				if (targets === undefined) {
					protocolError(res, clientProtocol, 404, `routing group "${groupName}" is not defined in this gateway`);
					return;
				}
				const byId = new Map(accounts.map((account) => [account.id, account]));
				chain = [];
				for (const target of targets) {
					const account = byId.get(target.account);
					// A target whose account is not in this pool is skipped rather than failing the request.
					if (account === undefined) continue;
					chain.push({ account, model: upstreamModel(account, target.model) ?? target.model });
				}
				if (chain.length === 0) {
					protocolError(res, clientProtocol, 404, `routing group "${groupName}" has no account in this gateway`);
					return;
				}
			}
			const candidates = accounts.filter((account) => upstreamModel(account, canonical.model) !== undefined);
			if (chain === undefined && candidates.length === 0) {
				protocolError(res, clientProtocol, 404, `model ${canonical.model} is not served by this gateway`);
				return;
			}

			const sessionId = header(req, "x-anvil-session");
			// A group is a model of its own to the switch gate: it is known by `group/<name>` and by the
			// provider of its first target, and once a request may use it the whole chain stays available.
			const groupProvider = chain === undefined ? undefined : chain[0].account.provider;
			let allowed = candidates;
			let reason = "primary";
			if (sessionId !== undefined) {
				const current = state.session(sessionId);
				if (current !== undefined) {
					const approval = header(req, "x-anvil-gate-approval");
					const approved = approval === undefined ? undefined : state.approve(sessionId, approval);
					if (chain !== undefined) {
						if (approved !== undefined) {
							reason = `approved-switch:${approval}`;
						} else if (current.model === canonical.model) {
							reason = "primary";
						} else if (current.provider === groupProvider) {
							reason = "sticky";
						} else {
							const gate = state.createGate(
								sessionId,
								current,
								{ provider: groupProvider ?? "group", model: canonical.model },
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
					} else {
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
								{ provider: target.provider, model: upstreamModel(target, canonical.model) ?? canonical.model },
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
			}

			// The attempts in the order they are tried: a group's chain as configured, or the pool's order.
			const attempts =
				chain ??
				pool.order(allowed, canonical.model).map((account) => ({
					account,
					model: upstreamModel(account, canonical.model) ?? canonical.model,
				}));
			const first = chain !== undefined || pool.strategy === "order" ? reason : `${reason}:${pool.strategy}`;
			let lastError: { status: number; message: string } | undefined;
			for (const [index, { account, model }] of attempts.entries()) {
				const decision: RouteDecision = {
					accountId: account.id,
					provider: account.provider,
					model,
					protocol: account.protocol,
					reason: index === 0 ? first : `failover:${lastError?.status ?? "error"}`,
					attempt: index + 1,
				};
				log(`route ${decision.accountId} via ${decision.protocol} (${decision.reason})`);
				// Each account sends the request its own protocol understands, with its own settings.
				const upstreamRequest = withProviderOptions({ ...canonical, model }, account.options);
				pool.acquire(account);
				let upstream: Response;
				try {
					upstream = await send(account, upstreamRequest);
					if (AUTH_STATUSES.has(upstream.status) && tokens.canRefresh(account)) {
						const refreshed = await tokens.refresh(account);
						if (refreshed.ok) {
							await upstream.body?.cancel().catch(() => {});
							log(`retrying ${account.id} with a fresh key`);
							upstream = await send(account, upstreamRequest);
						}
					}
				} catch (error) {
					lastError = {
						status: 502,
						message: `upstream ${account.id} is unreachable: ${error instanceof Error ? error.message : String(error)}`,
					};
					state.usage.fail(account, model);
					pool.release(account, { ok: false, status: 502 });
					log(`failover from ${account.id}: ${lastError.message}`);
					continue;
				}
				if (!upstream.ok) {
					const text = await upstream.text().catch(() => "");
					lastError = { status: upstream.status, message: text.slice(0, 2000) || upstream.statusText };
					state.usage.fail(account, model);
					const wait = retryAfterMs(upstream.headers);
					pool.release(account, {
						ok: false,
						status: upstream.status,
						...(wait === undefined ? {} : { retryAfterMs: wait }),
					});
					log(`failover from ${account.id}: HTTP ${upstream.status}`);
					if (RETRYABLE_STATUSES.has(upstream.status)) continue;
					break;
				}
				if (sessionId !== undefined) {
					// A group is remembered under its own name; a plain model under the account that served it.
					state.record(
						sessionId,
						chain === undefined
							? { provider: account.provider, model }
							: { provider: groupProvider ?? account.provider, model: canonical.model },
					);
				}
				res.setHeader("x-anvil-account", decision.accountId);
				res.setHeader("x-anvil-route-reason", decision.reason);
				if (canonical.stream) {
					let usage: CanonicalUsage | undefined;
					try {
						await pipeStream(res, upstream, account.protocol, clientProtocol, (reported) => {
							usage = reported;
						});
					} finally {
						state.usage.succeed(account, model, usage);
						pool.release(account, { ok: true, status: upstream.status });
					}
				} else {
					const usage = await pipeJson(res, upstream, account.protocol, clientProtocol);
					if (usage === undefined) state.usage.fail(account, model);
					else state.usage.succeed(account, model, usage);
					pool.release(account, { ok: true, status: upstream.status });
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

export async function startGateway(
	options: StartGatewayOptions,
): Promise<{ server: Server; url: string; usage?: UsageFile }> {
	const log = options.logger ?? (() => {});
	const quotas = options.quotas ?? new QuotaLedger(options.accounts, { now: options.now });
	let usage: UsageFile | undefined;
	if (options.usageFile !== undefined) {
		if (options.state !== undefined) throw new Error("usageFile needs a gateway that owns its state");
		usage = await openUsageFile(options.usageFile, {
			onError: (error) => log(`could not write ${options.usageFile}: ${error instanceof Error ? error.message : String(error)}`),
			onReplay: (record) => quotas.apply(record),
		});
	}
	if (options.tokensFile !== undefined && options.tokens !== undefined) {
		throw new Error("tokensFile needs a gateway that builds its own token store");
	}
	const openTokens = (accounts: readonly GatewayAccount[]): Promise<TokenStore> =>
		openTokenStore(accounts, {
			logger: log,
			...(options.now === undefined ? {} : { now: options.now }),
			...(options.tokensFile === undefined ? {} : { file: options.tokensFile }),
		});
	const tokens = options.tokens ?? (await openTokens(options.accounts));
	// Every handler the gateway builds shares one state and one quota ledger, so a reload keeps the
	// usage totals, the sessions and the gates; only the accounts, strategy, cooldown and groups change.
	const state = options.state ?? new GatewayState(usage?.ledger);
	let strategy = options.strategy;
	let cooldownMs = options.cooldownMs;
	let groups = options.groups;
	const buildHandler = (
		accounts: GatewayAccount[],
		store: TokenStore,
		observeUsage: boolean,
	): ((req: IncomingMessage, res: ServerResponse) => Promise<void>) =>
		createGatewayHandler({
			...options,
			accounts,
			groups: groups ?? {},
			state,
			tokens: store,
			quotas,
			observeUsage,
			...(strategy === undefined ? {} : { strategy }),
			...(cooldownMs === undefined ? {} : { cooldownMs }),
		});
	let handler = buildHandler(options.accounts, tokens, true);
	await tokens.prime();

	const reload = async (): Promise<string[]> => {
		if (options.reload === undefined) throw new Error("this gateway cannot reload");
		const next = await options.reload();
		// A caller that handed in its own token store keeps it; otherwise the new accounts get a store
		// of their own, primed so an account that mints its key starts able to serve.
		const nextTokens = options.tokens ?? (await openTokens(next.accounts));
		if (options.tokens === undefined) await nextTokens.prime();
		strategy = next.strategy ?? strategy;
		cooldownMs = next.cooldownMs ?? cooldownMs;
		// A reload that names groups (even an empty map) replaces them; one that leaves the key out keeps them.
		if ("groups" in next) groups = next.groups;
		quotas.setAccounts(next.accounts);
		handler = buildHandler(next.accounts, nextTokens, false);
		return next.accounts.map((account) => account.id);
	};

	// Reloads run one after another, so two edits landing together cannot swap handlers out of order.
	let reloads: Promise<void> = Promise.resolve();
	const answerReload = (res: ServerResponse): void => {
		if (options.reload === undefined) {
			json(res, 404, { error: "this gateway cannot reload; restart it to apply the change" });
			return;
		}
		const attempt = async (): Promise<void> => {
			try {
				json(res, 200, { ok: true, accounts: await reload() });
			} catch (error) {
				json(res, 400, { error: error instanceof Error ? error.message : String(error) });
			}
		};
		reloads = reloads.then(attempt, attempt);
	};

	const host = options.host ?? "127.0.0.1";
	const server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://gateway.local");
		if (url.pathname === "/admin/reload") {
			if (req.method === "POST") {
				answerReload(res);
				return;
			}
			json(res, 404, { error: `no route for ${req.method} ${url.pathname}` });
			return;
		}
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
	return { server, url: `http://${host}:${port}`, ...(usage === undefined ? {} : { usage }) };
}

/** Re-exported so callers can build gate bodies without importing the protocol package. */
export type { ModelSwitchGate };
