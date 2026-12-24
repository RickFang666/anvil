/**
 * The keys a gateway sends upstream, and the commands that mint a fresh one: an account that names a
 * `tokenCommand` asks for a new key when it starts without one, whenever an upstream refuses the key
 * it has, and when `POST /pool/refresh` says so. A key never leaves this module; `/pool` reports when
 * each one was minted, never what it is.
 */

import { spawn } from "node:child_process";
import type { GatewayAccount, TokenCommand } from "./accounts.ts";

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
}

export interface TokenStoreOptions {
	/** Runs a token command. Default: `runTokenCommand`, a child process. */
	run?: TokenRunner;
	/** The clock the store reads. Default: `Date.now`. */
	now?: () => number;
	logger?: (message: string) => void;
}

interface KeyState {
	key: string;
	refreshes: number;
	refreshedAt?: number;
	lastError?: string;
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

	constructor(accounts: readonly GatewayAccount[], options: TokenStoreOptions = {}) {
		this.#accounts = accounts;
		this.#run = options.run ?? runTokenCommand;
		this.#now = options.now ?? Date.now;
		this.#log = options.logger ?? (() => {});
		for (const account of accounts) {
			this.#states.set(account.id, { key: account.apiKey, refreshes: 0 });
		}
	}

	/** The key this account sends upstream right now. */
	keyOf(account: GatewayAccount): string {
		return this.#states.get(account.id)?.key ?? account.apiKey;
	}

	/** Whether a command can mint a new key for this account. */
	canRefresh(account: GatewayAccount): boolean {
		return account.tokenCommand !== undefined;
	}

	/**
	 * Mint a new key for this account. Calls that overlap share one run of the command, and a command
	 * that fails leaves the key the account already has in place.
	 */
	refresh(account: GatewayAccount): Promise<TokenRefresh> {
		const command = account.tokenCommand;
		if (command === undefined) {
			return Promise.resolve({ id: account.id, ok: false, error: "the account names no tokenCommand" });
		}
		const running = this.#pending.get(account.id);
		if (running !== undefined) return running;
		const attempt = this.#mint(account, command);
		this.#pending.set(account.id, attempt);
		void attempt.then(() => this.#pending.delete(account.id));
		return attempt;
	}

	/** Mint a key for every account that names a command and has none yet, so the gateway starts able to serve. */
	async prime(): Promise<TokenRefresh[]> {
		const waiting = this.#accounts.filter((account) => this.canRefresh(account) && this.keyOf(account) === "");
		return Promise.all(waiting.map((account) => this.refresh(account)));
	}

	snapshot(): TokenSnapshot[] {
		return this.#accounts.map((account) => {
			const state = this.#states.get(account.id);
			return {
				id: account.id,
				refreshes: state?.refreshes ?? 0,
				...(state?.refreshedAt === undefined ? {} : { refreshedAt: state.refreshedAt }),
				...(state?.lastError === undefined ? {} : { lastError: state.lastError }),
			};
		});
	}

	async #mint(account: GatewayAccount, command: TokenCommand): Promise<TokenRefresh> {
		let state = this.#states.get(account.id);
		if (state === undefined) {
			state = { key: account.apiKey, refreshes: 0 };
			this.#states.set(account.id, state);
		}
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
}
