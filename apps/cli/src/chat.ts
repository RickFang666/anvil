/**
 * The interactive shell: one session, one turn per submitted line, and everything a run reports
 * printed while it happens. The terminal stays out of here — lines arrive as an async iterable and
 * text leaves through `write` — so the same loop serves a TTY, a pipe and a test.
 */

import type { Approver } from "@anvil/policy";
import { runPrompt, type RunOptions, type RunResult } from "@anvil/server";

export interface ChatIO {
	/** Lines the user submits, in order. The chat ends when the iterable ends. */
	lines: AsyncIterable<string>;
	/** Everything the chat prints. */
	write(text: string): void;
	/** Called right before the chat waits for the next line, so a terminal can draw its prompt. */
	beforeInput?: () => void;
	/** Signal that cancels the turn about to start. */
	turnSignal?: () => AbortSignal | undefined;
	/** Called once the turn is over, whatever its outcome. */
	turnEnd?: () => void;
}

export type ChatOptions = Omit<
	RunOptions,
	"prompt" | "resume" | "fork" | "forkEntry" | "onTextDelta" | "onEvent" | "onApproval" | "signal"
> & {
	/** Session the chat continues. Without one the first message starts a new session. */
	resume?: string;
	/** Asked before a tool call the permission mode does not allow on its own. Default: ask inline. */
	approve?: Approver;
};

export interface ChatCommand {
	name: string;
	description: string;
}

export const CHAT_COMMANDS: readonly ChatCommand[] = [
	{ name: "/help", description: "list these commands" },
	{ name: "/session", description: "print the session id and its file" },
	{ name: "/new", description: "start a new session on the next message" },
	{ name: "/resume <id>", description: "continue another session" },
	{ name: "/exit", description: "leave the chat" },
];

function statusLine(result: RunResult): string {
	const { usage } = result;
	const parts = [
		result.stopReason,
		`${usage.totalTokens} tokens`,
		`$${usage.cost.total.toFixed(4)}`,
		`session ${result.sessionId.slice(0, 8)}`,
	];
	if (result.compactions > 0) parts.push(`compacted x${result.compactions}`);
	if (result.budgetStop !== undefined) parts.push(`budget ${result.budgetStop.limit} reached`);
	return `[anvil] ${parts.join(" · ")}`;
}

/** One session, one turn per line. Returns when the user leaves or the lines run out. */
export async function chat(io: ChatIO, options: ChatOptions): Promise<void> {
	const { approve: approver, resume, ...runOptions } = options;
	const iterator = io.lines[Symbol.asyncIterator]();
	let sessionId = resume;
	let sessionFile: string | undefined;

	const readLine = async (): Promise<string | undefined> => {
		const next = await iterator.next();
		return next.done === true ? undefined : next.value;
	};

	// An approval question takes the next submitted line, so nothing else can consume the answer.
	const approve: Approver =
		approver ??
		(async (request) => {
			io.write(`\n[anvil] allow ${request.tool} (${request.effect})? [y/N] `);
			const answer = await readLine();
			return answer !== undefined && /^(y|yes)$/i.test(answer.trim()) ? "allow" : "deny";
		});

	io.write("[anvil] chat: /help for commands, /exit to leave\n");
	try {
		for (;;) {
			io.beforeInput?.();
			const raw = await readLine();
			if (raw === undefined) break;
			const line = raw.trim();
			if (line.length === 0) continue;

			if (line.startsWith("/")) {
				const [name = "", ...rest] = line.split(/\s+/);
				if (name === "/exit" || name === "/quit") break;
				if (name === "/help") {
					io.write("[anvil] commands:\n");
					for (const command of CHAT_COMMANDS) {
						io.write(`  ${command.name.padEnd(14, " ")}${command.description}\n`);
					}
					continue;
				}
				if (name === "/session") {
					io.write(
						sessionId === undefined
							? "[anvil] no session yet: the first message starts one\n"
							: `[anvil] session ${sessionId}${sessionFile === undefined ? "" : ` -> ${sessionFile}`}\n`,
					);
					continue;
				}
				if (name === "/new") {
					sessionId = undefined;
					sessionFile = undefined;
					io.write("[anvil] the next message starts a new session\n");
					continue;
				}
				if (name === "/resume") {
					const target = rest[0];
					if (target === undefined) {
						io.write("[anvil] usage: /resume <session-id>\n");
						continue;
					}
					sessionId = target;
					sessionFile = undefined;
					io.write(`[anvil] continuing ${target}\n`);
					continue;
				}
				io.write(`[anvil] unknown command ${name}: try /help\n`);
				continue;
			}

			const signal = io.turnSignal?.();
			let result: RunResult;
			try {
				result = await runPrompt({
					...runOptions,
					prompt: line,
					...(sessionId === undefined ? {} : { resume: sessionId }),
					onApproval: approve,
					...(signal === undefined ? {} : { signal }),
					onTextDelta: (delta) => io.write(delta),
					onEvent: (event) => {
						if (event.type === "tool_execution_start") io.write(`\n[tool] ${event.toolName}\n`);
						if (event.type === "tool_execution_end" && event.isError) {
							io.write(`[tool] ${event.toolName} failed\n`);
						}
					},
				});
			} catch (error) {
				io.write(`\n[anvil] error: ${error instanceof Error ? error.message : String(error)}\n`);
				continue;
			} finally {
				io.turnEnd?.();
			}
			sessionId = result.sessionId;
			sessionFile = result.sessionFile;
			if (result.error !== undefined) io.write(`\n[anvil] error: ${result.error}\n`);
			for (const denial of result.permissionDenials) {
				io.write(`[anvil] denied ${denial.tool} (${denial.effect}): ${denial.reason}\n`);
			}
			io.write(`\n${statusLine(result)}\n`);
		}
	} finally {
		await iterator.return?.();
	}
	io.write("[anvil] bye\n");
}
