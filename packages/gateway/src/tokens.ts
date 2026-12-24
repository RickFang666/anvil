/**
 * The keys a gateway sends upstream, and the two ways an account gets a fresh one: a `tokenCommand`
 * it runs, or a `login` it signed in with. An account that names a command asks for a new key when it
 * starts without one, whenever an upstream refuses the key it has, and when `POST /pool/refresh` says
 * so; an account that signed in keeps the token the provider issued and buys a new one with its
 * refresh token. A key never leaves this module; `/pool` reports when each one was minted, never what
 * it is.
 */

import { spawn } from "node:child_process";
import type { AccountLogin, GatewayAccount, TokenCommand } from "./accounts.ts";
import { readLoginFile, saveLoginRecord, type LoginRecord, type LoginRecords } from "./login-file.ts";
import { refreshLoginToken, type LoginRefresher } from "./login.ts";

/** Runs a token command and resolves the key it printed. */
export type TokenRunner = (command: TokenCommand) => Promise<string>;

export interface TokenRefresh {
	id: string;
	ok: boolean;
	/** Why no key was minted. */
	error?: string;
}

/** What may be said about an account's key: how often a command minted one, and when it last failed. */
export interface TokenSnapshot {
	id: string;
	/** How many times a command minted a key for this account. */
	refreshes: number;
	/** When a command last minted one, in epoch milliseconds. */
	refreshedAt?: number;
	/** Why the last attempt failed, when it did. */
	lastError?: string;
	/** Whether the gateway holds a token for this account. Only an account that signs in says so. */
	signedIn?: boolean;
	/** When the token the gateway holds stops working, in epoch milliseconds. */
	expiresAt?: number;
}

export interface TokenStoreOptions {
	/** Runs a token command. Default: `runTokenCommand`, a child process. */
	run?: TokenRunner;
	/** The clock the store reads. Default: `Date.now`. */
	now?: () => number;
	logger?: (message: string) => void;
	/** The tokens the accounts signed in with, as a token file holds them. */
	logins?: LoginRecords;
	/** Reads the token file again, for a sign-in that happened while the gateway runs. */
	load?: () => Promise<LoginRecords>;
	/** Keeps a refreshed token, so a restart does not need a new sign-in. */
	save?: (id: string, record: LoginRecord) => Promise<void> | void;
	/** Buys a new access token with a refresh token. Default: `refreshLoginToken`. */
	refreshLogin?: LoginRefresher;
	/** The fetch the sign-in flows use. Default: `globalThis.fetch`. */
	fetch?: typeof globalThis.fetch;
}

interface KeyState {
	key: string;
	refreshes: number;
	refreshedAt?: number;
	lastError?: string;
	login?: LoginRecord;
}

/** How long the default runner lets a command run before it kills it. */
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

/** Runs a command and resolves what it printed on standard output; a command that fails or hangs rejects. */
export const runTokenCommand: TokenRunner = (command) =>
	new Promise<string>((resolve, reject) => {
		const child = spawn(command.command, command.args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const settle = (finish: () => void): void => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			finish();
		};
		timer = setTimeout(() => {
			child.kill();
			settle(() => reject(new Error(`${command.command} did not finish within ${DEFAULT_TIMEOUT_MS / 1000}s`)));
		}, DEFAULT_TIMEOUT_MS);
		let out = "";
		let err = "";
		child.stdout.on("data", (chunk: Buffer) => {
			if (out.length < MAX_OUTPUT_BYTES) out += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (err.length < MAX_OUTPUT_BYTES) err += chunk.toString("utf8");
		});
		child.once("error", (error) => {
			settle(() => reject(new Error(`could not start ${command.command}: ${error.message}`)));
		});
		child.once("close", (code) => {
			const complaint = err.trim().slice(0, 300);
			settle(() =>
				code === 0
					? resolve(out)
					: reject(new Error(`${command.command} exited with code ${code}${complaint === "" ? "" : `: ${complaint}`}`)),
			);
		});
	});

export class TokenStore {
	readonly #accounts: readonly GatewayAccount[];
	readonly #states = new Map<string, KeyState>();
	readonly #pending = new Map<string, Promise<TokenRefresh>>();
	readonly #run: TokenRunner;
	readonly #now: () => number;
	readonly #log: (message: string) => void;
	readonly #load: (() => Promise<LoginRecords>) | undefined;
	readonly #save: ((id: string, record: LoginRecord) => Promise<void> | void) | undefined;
	readonly #refreshLogin: LoginRefresher;
	readonly #fetch: typeof globalThis.fetch | undefined;

	constructor(accounts: readonly GatewayAccount[], options: TokenStoreOptions = {}) {
		this.#accounts = accounts;
		this.#run = options.run ?? runTokenCommand;
		this.#now = options.now ?? Date.now;
		this.#log = options.logger ?? (() => {});
		this.#load = options.load;
		this.#save = options.save;
		this.#refreshLogin = options.refreshLogin ?? refreshLoginToken;
		this.#fetch = options.fetch;
		for (const account of accounts) {
			const login = options.logins?.[account.id];
			this.#states.set(account.id, {
				key: login?.accessToken ?? account.apiKey,
				refreshes: 0,
				...(login === undefined ? {} : { login }),
			});
		}
	}

	/** The key this account sends upstream right now. */
	keyOf(account: GatewayAccount): string {
		return this.#states.get(account.id)?.key ?? account.apiKey;
	}

	/** Whether a command or a sign-in can get a new key for this account. */
	canRefresh(account: GatewayAccount): boolean {
		return account.tokenCommand !== undefined || account.login !== undefined;
	}

	/**
	 * Get a new key for this account. Calls that overlap share one attempt, and an attempt that fails
	 * leaves the key the account already has in place.
	 */
	refresh(account: GatewayAccount): Promise<TokenRefresh> {
		if (!this.canRefresh(account)) {
			return Promise.resolve({ id: account.id, ok: false, error: "the account names no tokenCommand and no login" });
		}
		const running = this.#pending.get(account.id);
		if (running !== undefined) return running;
		const command = account.tokenCommand;
		const attempt = command === undefined ? this.#renewLogin(account) : this.#mint(account, command);
		this.#pending.set(account.id, attempt);
		void attempt.then(() => this.#pending.delete(account.id));
		return attempt;
	}

	/**
	 * Get a key for every account that can and has none yet, and renew a sign-in that has already
	 * expired, so the gateway starts able to serve.
	 */
	async prime(): Promise<TokenRefresh[]> {
		const waiting = this.#accounts.filter((account) => this.canRefresh(account) && this.#wantsKey(account));
		return Promise.all(waiting.map((account) => this.refresh(account)));
	}

	snapshot(): TokenSnapshot[] {
		return this.#accounts.map((account) => {
			const state = this.#states.get(account.id);
			const expiresAt = state?.login?.expiresAt;
			return {
				id: account.id,
				refreshes: state?.refreshes ?? 0,
				...(state?.refreshedAt === undefined ? {} : { refreshedAt: state.refreshedAt }),
				...(state?.lastError === undefined ? {} : { lastError: state.lastError }),
				...(account.login === undefined ? {} : { signedIn: state?.login !== undefined }),
				...(account.login === undefined || expiresAt === undefined ? {} : { expiresAt }),
			};
		});
	}

	#stateOf(account: GatewayAccount): KeyState {
		let state = this.#states.get(account.id);
		if (state === undefined) {
			state = { key: account.apiKey, refreshes: 0 };
			this.#states.set(account.id, state);
		}
		return state;
	}

	#wantsKey(account: GatewayAccount): boolean {
		const state = this.#states.get(account.id);
		if ((state?.key ?? account.apiKey) === "") return true;
		const expiresAt = state?.login?.expiresAt;
		return account.login !== undefined && expiresAt !== undefined && expiresAt <= this.#now();
	}

	async #mint(account: GatewayAccount, command: TokenCommand): Promise<TokenRefresh> {
		const state = this.#stateOf(account);
		try {
			const printed = (await this.#run(command)).trim();
			if (printed.length === 0) throw new Error(`${command.command} printed no key`);
			state.key = printed;
			state.refreshes++;
			state.refreshedAt = this.#now();
			delete state.lastError;
			this.#log(`minted a new key for ${account.id}`);
			return { id: account.id, ok: true };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			state.lastError = message;
			this.#log(`could not mint a key for ${account.id}: ${message}`);
			return { id: account.id, ok: false, error: message };
		}
	}

	async #renewLogin(account: GatewayAccount): Promise<TokenRefresh> {
		const login = account.login;
		const state = this.#stateOf(account);
		if (login === undefined) return { id: account.id, ok: false, error: "the account names no login" };
		try {
			let record = state.login;
			if (record === undefined && this.#load !== undefined) {
				const loaded = (await this.#load())[account.id];
				if (loaded !== undefined) {
					record = loaded;
					state.login = loaded;
					state.key = loaded.accessToken;
					this.#log(`picked up the token ${account.id} signed in with`);
				}
			}
			if (record === undefined) {
				throw new Error(`account "${account.id}" is not signed in; run \`anvil login ${account.id}\``);
			}
			if (record.refreshToken === undefined) {
				if (record.expiresAt !== undefined && record.expiresAt <= this.#now()) {
					throw new Error(
						`the token of ${account.id} expired and carries no refresh token; sign in again with \`anvil login ${account.id}\``,
					);
				}
				state.refreshes++;
				state.refreshedAt = this.#now();
				delete state.lastError;
				return { id: account.id, ok: true };
			}
			const next = await this.#refreshLogin(login, record.refreshToken, {
				...(this.#fetch === undefined ? {} : { fetch: this.#fetch }),
				now: this.#now,
			});
			const kept: LoginRecord = {
				accessToken: next.accessToken,
				...(next.refreshToken === undefined ? {} : { refreshToken: next.refreshToken }),
				...(next.expiresAt === undefined ? {} : { expiresAt: next.expiresAt }),
			};
			state.key = kept.accessToken;
			state.login = kept;
			state.refreshes++;
			state.refreshedAt = this.#now();
			delete state.lastError;
			await this.#save?.(account.id, kept);
			this.#log(`renewed the token of ${account.id}`);
			return { id: account.id, ok: true };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			state.lastError = message;
			this.#log(`could not renew the token of ${account.id}: ${message}`);
			return { id: account.id, ok: false, error: message };
		}
	}
}

/**
 * A token store for a gateway that keeps its sign-ins in a file: the file is read at start, read
 * again for an account that has none, and rewritten whenever a token is renewed.
 */
export async function openTokenStore(
	accounts: readonly GatewayAccount[],
	options: TokenStoreOptions & { file?: string } = {},
): Promise<TokenStore> {
	const { file, ...rest } = options;
	if (file === undefined) return new TokenStore(accounts, rest);
	return new TokenStore(accounts, {
		...rest,
		logins: await readLoginFile(file),
		load: () => readLoginFile(file),
		save: (id, record) => saveLoginRecord(file, id, record),
	});
}
