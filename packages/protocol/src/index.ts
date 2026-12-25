/**
 * Shared domain types: session entries, the event envelope, and gateway routing decisions.
 * Zero dependencies, so every layer (CLI, server, gateway, future clients) can import it.
 */

/** Every protocol a client may speak to the gateway. */
export type WireProtocol =
	| "anthropic-messages"
	| "openai-chat-completions"
	| "openai-responses"
	| "gemini-generate-content";

/** Every protocol an upstream account can speak: the client protocols plus Bedrock, Cohere and Mistral. */
export type UpstreamProtocol = WireProtocol | "bedrock-converse" | "cohere-chat" | "mistral-chat";

/** How an API key is presented to an upstream. */
export type WireAuth = "x-api-key" | "bearer" | "x-goog-api-key";

export interface ModelRef {
	provider: string;
	model: string;
}

// ---------------------------------------------------------------------------------------------
// Session tree
// ---------------------------------------------------------------------------------------------

export type SessionEntryKind = "meta" | "message" | "summary";

/** One node of the session tree. `parentId` is null only for the root entry. */
export interface SessionEntry<TPayload = unknown> {
	/** Short random id, unique within the session. */
	id: string;
	parentId: string | null;
	kind: SessionEntryKind;
	payload: TPayload;
	timestamp: number;
}

export interface SessionMetaPayload {
	cwd: string;
	model: ModelRef;
	/** Free-form label shown by `anvil sessions`. */
	title?: string;
	/** Set on the root entry of a session that was forked from another one. */
	forkedFrom?: { sessionId: string; entryId: string | null };
}

/**
 * Appended by compaction. The original entries stay in the file; replaying the session replaces
 * everything before `firstKeptEntryId` with `summary`.
 */
export interface SummaryPayload {
	summary: string;
	firstKeptEntryId: string;
	droppedEntryIds: string[];
}

// ---------------------------------------------------------------------------------------------
// Domain events
// ---------------------------------------------------------------------------------------------

interface DomainEventBase {
	/** Monotonic per session, starting at 1. Consumers use it to detect gaps and order replays. */
	seq: number;
	sessionId: string;
	timestamp: number;
}

export type DomainEvent =
	| (DomainEventBase & { type: "session.created"; cwd: string; model: ModelRef })
	| (DomainEventBase & { type: "session.forked"; from: string; entryId: string | null })
	| (DomainEventBase & {
			type: "session.compacted";
			droppedEntries: number;
			tokensBefore: number;
			tokensAfter: number;
	  })
	| (DomainEventBase & { type: "session.entry"; entry: SessionEntry })
	| (DomainEventBase & { type: "run.started"; prompt: string })
	| (DomainEventBase & {
			type: "run.budget_exceeded";
			limit: "tokens" | "cost";
			spent: number;
			limitValue: number;
	  })
	| (DomainEventBase & { type: "run.finished"; stopReason: string; error?: string })
	| (DomainEventBase & {
			type: "provider.retry";
			attempt: number;
			delayMs: number;
			reason: "status" | "network";
			status?: number;
			error?: string;
	  })
	| (DomainEventBase & { type: "tool.started"; tool: string; toolCallId: string })
	| (DomainEventBase & {
			type: "todo.updated";
			items: { content: string; status: "pending" | "in_progress" | "completed" }[];
	  })
	| (DomainEventBase & {
			type: "ask.requested";
			question: string;
			choices?: string[];
	  })
	| (DomainEventBase & { type: "ask.answered"; question: string; answer?: string })
	| (DomainEventBase & {
			type: "tool.finished";
			tool: string;
			toolCallId: string;
			isError: boolean;
			durationMs?: number;
	  })
	| (DomainEventBase & {
			type: "policy.denied";
			tool: string;
			effect: string;
			mode: string;
			reason: string;
			rule?: string;
	  })
	| (DomainEventBase & {
			type: "hook.failed";
			hook: "beforeTool" | "afterTool" | "runFinished";
			tool?: string;
			command: string;
			failure: string;
			durationMs: number;
	  })
	| (DomainEventBase & {
			type: "hook.denied";
			tool: string;
			command: string;
			reason: string;
			durationMs: number;
	  });

// ---------------------------------------------------------------------------------------------
// Gateway routing
// ---------------------------------------------------------------------------------------------

export interface RouteDecision {
	accountId: string;
	provider: string;
	model: string;
	protocol: UpstreamProtocol;
	/** Why this account was chosen, e.g. "sticky", "failover:429", "primary". */
	reason: string;
	/** 1 for the first attempt of a request. */
	attempt: number;
}

/** Bounded context a client needs to decide whether a mid-session model switch is safe. */
export const MAX_GATE_DIFF_BYTES = 8 * 1024;
export const MAX_GATE_TEST_OUTPUT_BYTES = 4 * 1024;

/**
 * A pending cross-provider model switch. The gateway refuses the switch until the client approves
 * `gateId`, and never replays the full transcript in the refusal: only the bounded diff and the
 * bounded failing-test output travel with it.
 */
export interface ModelSwitchGate {
	gateId: string;
	from: ModelRef;
	to: ModelRef;
	/** Bounded to {@link MAX_GATE_DIFF_BYTES}. */
	diff: string;
	/** Bounded to {@link MAX_GATE_TEST_OUTPUT_BYTES}. */
	failingTestOutput?: string;
	createdAt: number;
}
