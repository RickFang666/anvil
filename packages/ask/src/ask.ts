/**
 * The `ask_user` tool: a run that meets a decision only a person can make stops and asks, instead of
 * guessing. The answer comes back as the tool result, so the run continues in the same turn.
 */

import type { AgentTool } from "@anvil-agent/agent-core";
import { arr, obj, opt, str } from "@anvil-agent/schema";
import { textResult } from "@anvil-agent/tools";

export const ASK_TOOL = "ask_user";

/** What the run wants to know, and the answers it expects when there are only a few. */
export interface AskRequest {
	question: string;
	choices?: string[];
}

/** Answers a question. Undefined means nobody answered, and the run has to decide for itself. */
export type Asker = (request: AskRequest) => string | undefined | Promise<string | undefined>;

/** What the tool reports, beside the answer the model reads. */
export interface AskDetails {
	question: string;
	choices?: string[];
	answer?: string;
	/** False when the question went out and no answer came back. */
	answered: boolean;
}

export type AskEvent =
	| { type: "ask.requested"; question: string; choices?: string[] }
	| { type: "ask.answered"; question: string; answer?: string };

const parameters = obj({
	question: str({
		minLength: 1,
		maxLength: 500,
		description: "One question, in a sentence or two. Ask only what the answer decides.",
	}),
	choices: opt(
		arr(str({ minLength: 1, maxLength: 120 }), {
			minItems: 2,
			maxItems: 5,
			description: "The answers the person may pick from, when there are only a few.",
		}),
	),
});

/** The question as a host prints it: the question, then the choices it offers. */
export function renderQuestion(request: AskRequest): string {
	if (request.choices === undefined || request.choices.length === 0) return request.question;
	return [request.question, ...request.choices.map((choice, index) => `  ${index + 1}. ${choice}`)].join("\n");
}

/** What a person typed: a number picks the choice it counts, an empty line means no answer at all. */
export function parseAnswer(request: AskRequest, raw: string): string | undefined {
	const text = raw.trim();
	if (text === "") return undefined;
	const choices = request.choices;
	if (choices === undefined) return text;
	const index = Number(text);
	if (Number.isInteger(index) && index >= 1 && index <= choices.length) return choices[index - 1];
	return text;
}

/** A tool that only reads, so a read-only policy lets every call through. */
type ReadOnlyTool<TParameters extends object, TDetails> = AgentTool<TParameters, TDetails> & { effect: "read" };

/**
 * The question tool of one run. `ask` is whoever answers: a terminal, a chat, an editor. A question
 * nobody answers comes back as a plain result that tells the model to decide and say what it assumed,
 * so a run without a person keeps working instead of stopping on an error.
 */
export function createAskTool(
	ask: Asker,
	onEvent?: (event: AskEvent) => void,
): ReadOnlyTool<typeof parameters, AskDetails> {
	return {
		name: ASK_TOOL,
		label: "Ask",
		description:
			"Ask the person a question and wait for the answer. Use it when a decision is theirs to make and a wrong guess would cost real work; otherwise decide and say what you assumed. Offer choices when there are only a few answers.",
		parameters,
		// A question changes nothing in the workspace, so a read-only run may ask one.
		effect: "read",
		async execute(_toolCallId, params) {
			const request: AskRequest = {
				question: params.question.trim(),
				...(params.choices === undefined ? {} : { choices: params.choices.map((choice) => choice.trim()) }),
			};
			onEvent?.({ type: "ask.requested", ...request });
			const answer = (await ask(request))?.trim();
			const answered = answer !== undefined && answer !== "";
			onEvent?.({
				type: "ask.answered",
				question: request.question,
				...(answered ? { answer } : {}),
			});
			const details: AskDetails = {
				question: request.question,
				...(request.choices === undefined ? {} : { choices: [...request.choices] }),
				...(answered ? { answer } : {}),
				answered,
			};
			return answered
				? textResult(`The person answered: ${answer}`, details)
				: textResult("Nobody answered. Decide yourself and say what you assumed.", details);
		},
	};
}
