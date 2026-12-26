/**
 * The interactive shell: one session, one turn per submitted line, and everything a run reports
 * printed while it happens. The terminal stays out of here — lines arrive as an async iterable and
 * text leaves through `write` — so the same loop serves a TTY, a pipe and a test.
 */

import { parseAnswer, renderQuestion, type Asker } from "@anvil-agent/ask";
import { renderCommand, type PromptCommand } from "@anvil-agent/config";
import { checkpointDir, createCheckpointStore } from "@anvil-agent/checkpoints";
import { type Approver, isPermissionMode } from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt, type RunOptions, type RunResult } from "@anvil-agent/server";
import { createWorkspace, errorMessage } from "@anvil-agent/tools";
import { todoSummary } from "@anvil-agent/todo";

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
	/** The commands the workspace defines in `.anvil/commands`; a built-in command keeps its name. */
	commands?: readonly PromptCommand[];
	/** Asked before a tool call the permission mode does not allow on its own. Default: ask inline. */
	approve?: Approver;
};

export interface ChatCommand {
	name: string;
	description: string;
}

export const CHAT_COMMANDS: readonly ChatCommand[] = [
	{ name: "/help", description: "list these commands" },
	{ name: "/status", description: "print the model, the permission mode and the session" },
	{ name: "/usage", description: "print the tokens and the cost this chat has spent" },
	{ name: "/session", description: "print the session id and its file" },
	{ name: "/new", description: "start a new session on the next message" },
	{ name: "/resume <id>", description: "continue another session" },
	{ name: "/model <id>", description: "use another model from the next turn on" },
	{ name: "/permission <mode>", description: "use another permission mode from the next turn on" },
	{ name: "/undo [id]", description: "revert the newest checkpoint of this session" },
	{ name: "/exit", description: "leave the chat" },
];

const PERMISSION_MODES = "read-only|plan|approval-required|auto-edit|full-access";

function statusLine(result: RunResult, model: string): string {
	const { usage } = result;
	const parts = [
		result.stopReason,
		`${usage.totalTokens} tokens`,
		`$${usage.cost.total.toFixed(4)}`,
		`model ${model}`,
		result.permissionMode,
		`session ${result.sessionId.slice(0, 8)}`,
	];
	if (result.compactions > 0) parts.push(`compacted x${result.compactions}`);
	if (result.retries > 0) parts.push(`retried x${result.retries}`);
	if (result.budgetStop !== undefined) parts.push(`budget ${result.budgetStop.limit} reached`);
	return `[anvil] ${parts.join(" · ")}`;
}

/** One session, one turn per line. Returns when the user leaves or the lines run out. */
export async function chat(io: ChatIO, options: ChatOptions): Promise<void> {
	const { approve: approver, onAsk: asker, resume, commands: promptCommands, ...runOptions } = options;
	// What a turn runs with; `/model` and `/permission` change it for the turns that follow.
	const current = { ...runOptions };
	const builtIn = new Set([
		...CHAT_COMMANDS.map((command) => command.name.split(" ")[0] ?? command.name),
		"/quit",
		"/clear",
	]);
	const custom = new Map<string, PromptCommand>();
	for (const command of promptCommands ?? []) {
		if (builtIn.has(`/${command.name}`)) {
			io.write(`[anvil] /${command.name} is built in: ${command.file} is ignored\n`);
			continue;
		}
		custom.set(command.name, command);
	}
	const iterator = io.lines[Symbol.asyncIterator]();
	let sessionId = resume;
	let sessionFile: string | undefined;
	let turns = 0;
	let tokens = 0;
	let cost = 0;

	const readLine = async (): Promise<string | undefined> => {
		const next = await iterator.next();
		return next.done === true ? undefined : next.value;
	};

	/** One submitted message: a line that ends in a backslash continues on the next line. */
	const readMessage = async (): Promise<string | undefined> => {
		let text = await readLine();
		while (text !== undefined && text.endsWith("\\")) {
			const next = await readLine();
			if (next === undefined) {
				text = text.slice(0, -1);
				break;
			}
			text = `${text.slice(0, -1)}\n${next}`;
		}
		return text;
	};

	// An approval question and a question from the run both take the next submitted line, so they
	// wait for each other instead of racing for it.
	let waiting: Promise<unknown> = Promise.resolve();
	const oneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
		const result = waiting.then(task);
		waiting = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};
	const approve: Approver = (request) =>
		oneAtATime(async () => {
			if (approver !== undefined) return approver(request);
			io.write(`\n[anvil] allow ${request.tool} (${request.effect})? [y/N] `);
			const answer = await readLine();
			return answer !== undefined && /^(y|yes)$/i.test(answer.trim()) ? "allow" : "deny";
		});
	const ask: Asker = (request) =>
		oneAtATime(async () => {
			if (asker !== undefined) return asker(request);
			io.write(`\n[anvil] ${renderQuestion(request)}\n> `);
			const answer = await readLine();
			return answer === undefined ? undefined : parseAnswer(request, answer);
		});

	// Every turn reports what the run did; the todo list is the one thing worth a line of its own.
	const onDomainEvent = (event: DomainEvent): void => {
		options.onDomainEvent?.(event);
		if (event.type === "todo.updated") io.write(`\n[todo] ${todoSummary(event.items)}\n`);
	};

	io.write("[anvil] chat: /help for commands, /exit to leave\n");
	try {
		for (;;) {
			io.beforeInput?.();
			const raw = await readMessage();
			if (raw === undefined) break;
			const line = raw.trim();
			if (line.length === 0) continue;

			let prompt = line;
			let turnModel: string | undefined;
			if (line.startsWith("/")) {
				const [name = "", ...rest] = line.split(/\s+/);
				if (name === "/exit" || name === "/quit") break;
				if (name === "/help") {
					io.write("[anvil] commands:\n");
					for (const command of CHAT_COMMANDS) {
						io.write(`  ${command.name.padEnd(18, " ")}${command.description}\n`);
					}
					for (const command of custom.values()) {
						const usage = command.argumentHint === undefined ? `/${command.name}` : `/${command.name} ${command.argumentHint}`;
						io.write(`  ${usage.padEnd(18, " ")}${command.description === "" ? "(no description)" : command.description}\n`);
					}
					continue;
				}
				if (name === "/status") {
					const session = sessionId === undefined ? "no session yet" : `session ${sessionId.slice(0, 8)}`;
					io.write(
						`[anvil] model ${current.model} · permission ${current.permissionMode ?? "full-access"} · ${session}\n`,
					);
					continue;
				}
				if (name === "/usage") {
					io.write(`[anvil] ${turns} turn(s) · ${tokens} tokens · $${cost.toFixed(4)}\n`);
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
				if (name === "/new" || name === "/clear") {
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
				if (name === "/model") {
					const target = rest[0];
					if (target === undefined) {
						io.write("[anvil] usage: /model <model-id>\n");
						continue;
					}
					current.model = target;
					io.write(`[anvil] model is now ${target}\n`);
					continue;
				}
				if (name === "/permission") {
					const target = rest[0];
					if (target === undefined || !isPermissionMode(target)) {
						io.write(`[anvil] usage: /permission ${PERMISSION_MODES}\n`);
						continue;
					}
					current.permissionMode = target;
					io.write(`[anvil] permission mode is now ${target}\n`);
					continue;
				}
				if (name === "/undo") {
					if (sessionId === undefined) {
						io.write("[anvil] no session yet: nothing to undo\n");
						continue;
					}
					try {
						const store = createCheckpointStore(
							checkpointDir(current.cwd, sessionId),
							createWorkspace(current.cwd),
						);
						const undone = await store.undo(rest[0]);
						io.write(
							undone === undefined
								? "[anvil] nothing to undo\n"
								: `[anvil] ${undone.existed ? "restored" : "removed"} ${undone.path} (checkpoint ${undone.id})\n`,
						);
					} catch (error) {
						io.write(`[anvil] undo failed: ${errorMessage(error)}\n`);
					}
					continue;
				}
				const command = custom.get(name.slice(1));
				if (command === undefined) {
					io.write(`[anvil] unknown command ${name}: try /help\n`);
					continue;
				}
				prompt = renderCommand(command, rest);
				turnModel = command.model;
			}

			const signal = io.turnSignal?.();
			// The images belong to the first message; later turns continue the transcript without them.
			const images = turns === 0 ? current.images : undefined;
			let result: RunResult;
			try {
				result = await runPrompt({
					...current,
					...(images === undefined ? {} : { images }),
					...(turnModel === undefined ? {} : { model: turnModel }),
					prompt,
					...(sessionId === undefined ? {} : { resume: sessionId }),
					onApproval: approve,
					onAsk: ask,
					onDomainEvent,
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
			turns++;
			tokens += result.usage.totalTokens;
			cost += result.usage.cost.total;
			if (result.error !== undefined) io.write(`\n[anvil] error: ${result.error}\n`);
			for (const failure of result.hookFailures) io.write(`[anvil] hook problem: ${failure}\n`);
			for (const denial of result.permissionDenials) {
				io.write(`[anvil] denied ${denial.tool} (${denial.effect}): ${denial.reason}\n`);
			}
			io.write(`\n${statusLine(result, turnModel ?? current.model)}\n`);
		}
	} finally {
		await iterator.return?.();
	}
	io.write("[anvil] bye\n");
}
