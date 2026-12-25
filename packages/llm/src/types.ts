/**
 * Core LLM types.
 *
 * Trimmed from pi-ai's `types.ts` (MIT, (c) 2026 Earendil Inc.): the message, content, tool,
 * model, and stream-option shapes the agent loop needs, without pi's per-provider option
 * modules, image/classifier models, deferred responses, or telemetry.
 */

import type { ClientIdentity } from "./identity.ts";
import type { RetryInfo } from "./retry.ts";

export type { AssistantMessageEventStream } from "./vendor/event-stream.ts";

export type KnownApi =
	| "anthropic-messages"
	| "openai-completions"
	| "openai-responses"
	| "openai-codex-responses"
	| "azure-openai-responses"
	| "google-generative-ai"
	| "bedrock-converse-stream"
	| "mistral-conversations";

export type Api = KnownApi | (string & {});

export type ProviderId = string;

export type ToolChoice = "auto" | "none";
export type SamplingParams = Record<string, unknown>;
export type CacheRetention = "none" | "short" | "long";
export type Transport = "sse" | "websocket" | "websocket-cached" | "auto";

/** Token budgets for each thinking level (token-based providers only). */
export interface ThinkingBudgets {
	minimal?: number;
	low?: number;
	medium?: number;
	high?: number;
}

export type ProviderEnv = Record<string, string>;
export type ProviderHeaders = Record<string, string | null>;
export type FetchFunction = typeof globalThis.fetch;

export interface ProviderResponse {
	status: number;
	headers: Record<string, string>;
}

/** Authentication, HTTP transport, and lifecycle callbacks shared by provider requests. */
export interface ProviderRequestOptions<TModel = Model<Api>> {
	signal?: AbortSignal;
	apiKey?: string;
	/** Defaults to `globalThis.fetch`. */
	fetch?: FetchFunction;
	/** Provider-scoped environment values; they take precedence over process.env. */
	env?: ProviderEnv;
	/** Inspect or replace the payload before sending. Return undefined to keep it unchanged. */
	onPayload?: (payload: unknown, model: TModel) => unknown | undefined | Promise<unknown | undefined>;
	/** Invoked after each HTTP response is received, including error responses. */
	onResponse?: (response: ProviderResponse, model: TModel) => void | Promise<void>;
	/** Invoked before the client waits out a retry. */
	onRetry?: (info: RetryInfo, model: TModel) => void | Promise<void>;
	/** Merged with provider defaults; caller values win. A null value suppresses a default header. */
	headers?: ProviderHeaders;
	/** How the request identifies the calling app. */
	identity?: ClientIdentity;
	timeoutMs?: number;
	maxRetries?: number;
	/** Maximum delay to wait for a retry when the server requests a long wait. Default: 60000. */
	maxRetryDelayMs?: number;
}

export interface StreamOptions extends ProviderRequestOptions<Model<Api>> {
	/** Observer for each parsed provider stream event before normalization. Event data is read-only. */
	onProviderStreamEvent?: (data: unknown, model: Model<Api>) => void | Promise<void>;
	temperature?: number;
	/** Arbitrary sampling parameters merged into the request body as-is, over the named fields. */
	samplingParams?: SamplingParams;
	maxTokens?: number;
	/** Preferred transport for providers that support several. Others ignore it. */
	transport?: Transport;
	/** Prompt cache retention preference. Default: "short". */
	cacheRetention?: CacheRetention;
	/** Session identifier for providers that support session-based caching or routing. */
	sessionId?: string;
	/** Do not use or record server-side continuation state for this request (replays, cache warming). */
	disableContinuation?: boolean;
	metadata?: Record<string, unknown>;
}

/** Unified options with reasoning, passed to the simple stream entry points. */
export interface SimpleStreamOptions extends StreamOptions {
	/** Provider-neutral tool selection. When omitted, adapters use provider-specific behavior. */
	toolChoice?: ToolChoice;
	reasoning?: ThinkingLevel;
	thinkingBudgets?: ThinkingBudgets;
}

export interface TextSignatureV1 {
	v: 1;
	id: string;
	phase?: "commentary" | "final_answer";
}

export interface TextContent {
	type: "text";
	text: string;
	/** Provider-specific message metadata needed to replay the block. */
	textSignature?: string;
}

export interface ThinkingContent {
	type: "thinking";
	thinking: string;
	/** Provider-specific opaque or serialized reasoning replay data. */
	thinkingSignature?: string;
	/** True when safety filters redacted the thinking; the encrypted payload is in `thinkingSignature`. */
	redacted?: boolean;
}

export interface ImageContent {
	type: "image";
	/** Base64-encoded image data. */
	data: string;
	mimeType: string;
}

export interface ToolCall {
	type: "toolCall";
	id: string;
	name: string;
	arguments: JsonObject;
	/** Google-specific opaque signature for reusing thought context. */
	thoughtSignature?: string;
	/** OpenAI Responses namespace for calls to namespaced tools. */
	namespace?: string;
	/**
	 * Set when the model's complete arguments text was not a valid JSON object; `arguments` is then `{}`.
	 * Includes the text the model sent, so tool validation can report it.
	 */
	argumentsError?: string;
}

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** Subset of `cacheWrite` written with 1h retention. Only Anthropic reports this split. */
	cacheWrite1h?: number;
	/** Reasoning tokens, when reported. A subset of `output`. */
	reasoning?: number;
	/** Image output tokens, when reported. A subset of `output`. */
	imageOutput?: number;
	totalTokens: number;
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		/** Provider-reported billed total when available, otherwise the catalog estimate. */
		total: number;
		/** True when `total` is the billed cost reported by the provider. */
		totalFromProvider?: boolean;
	};
}

export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export interface DiagnosticErrorInfo {
	name?: string;
	message: string;
	stack?: string;
	code?: string | number;
}

export interface AssistantMessageDiagnostic {
	type: string;
	timestamp: number;
	error?: DiagnosticErrorInfo;
	details?: JsonObject;
}

/**
 * System instructions and tool declarations at one point in the transcript.
 *
 * The leading system message is the system prompt. Later system messages change it: `content` adds
 * instructions from that point on, `sections` replace or remove named prompt sections, and
 * `toolsAdded`/`toolsRemoved` change the tool set. Replaying every system message in order yields
 * the current prompt and tools.
 */
export interface SystemMessage {
	role: "system";
	/** Instruction text. On the leading message the base prompt; later, additional instructions. */
	content: string | TextContent[];
	/**
	 * Named prompt sections rendered verbatim after `content`. Later messages replace sections by
	 * name, and `null` removes one. Keep each section self-delimiting so the model can relate an
	 * update to the original.
	 */
	sections?: Record<string, string | null>;
	/** Complete definitions of tools that become available at this point. */
	toolsAdded?: Tool[];
	/** Tools that stop being available at this point. */
	toolsRemoved?: ToolReference[];
	timestamp: number;
}

export interface UserMessage {
	role: "user";
	content: string | (TextContent | ImageContent)[];
	timestamp: number;
}

export interface AssistantMessage {
	role: "assistant";
	content: (TextContent | ThinkingContent | ToolCall)[];
	api: Api;
	provider: ProviderId;
	model: string;
	/** Concrete model reported by the provider, when it reports one. */
	responseModel?: string;
	/** Provider-specific response identifier, when the upstream API exposes one. */
	responseId?: string;
	/** Exact provider-native effort level used for this response, when reported. */
	providerThinkingLevel?: string;
	/** Thinking level the agent loop requested for this response. */
	thinkingLevel?: ModelThinkingLevel;
	diagnostics?: AssistantMessageDiagnostic[];
	usage: Usage;
	stopReason: StopReason;
	errorMessage?: string;
	rawStopReason?: string;
	/** Provider indication of whether the model explicitly ended its turn. */
	endTurn?: boolean;
	/** Unix timestamp in milliseconds when the request started. */
	timestamp: number;
	/** Milliseconds from `timestamp` until the response ended, measured with a monotonic clock. */
	durationMs?: number;
}

export interface ToolResultMessage<TDetails = JsonValue> {
	role: "toolResult";
	toolCallId: string;
	toolName: string;
	content: (TextContent | ImageContent)[];
	details?: TDetails;
	/** Usage from the tool execution itself. Not part of main LLM context accounting. */
	usage?: Usage;
	isError: boolean;
	timestamp: number;
	/** Milliseconds the tool's execution took, measured with a monotonic clock. */
	durationMs?: number;
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;

/** OpenAI grammar variants for constrained sampling. */
export type GrammarFormat = "openai_lark" | "openai_regex";

export type GrammarVariants = Partial<Record<GrammarFormat, string>>;

/** Optional provider-side constrained sampling configs for a tool. */
export type ConstrainedSamplingConfig =
	| { type: "json_schema"; strict: "prefer" | "require" }
	| { type: "grammar"; variants: GrammarVariants };

/**
 * A tool the model may call. `parameters` is the JSON Schema of its arguments: @anvil-agent/schema's
 * builders (which also type the arguments, see `Static`), TypeBox schemas, or any JSON Schema object.
 */
export interface Tool<TParameters extends object = object> {
	name: string;
	description: string;
	parameters: TParameters;
	constrainedSampling?: false | ConstrainedSamplingConfig;
}

export interface ToolReference {
	name: string;
}

/**
 * Request input accepted by the simple stream entry points. `systemPrompt` and `tools` are
 * shorthand for a leading system message; `normalizeContext()` folds them into one before the
 * request reaches a provider.
 */
export interface Context {
	systemPrompt?: string;
	messages: Message[];
	tools?: Tool[];
}

declare const transcriptContextBrand: unique symbol;

/**
 * Normalized request context passed to providers. The prompt and tool declarations are carried by
 * the transcript's system messages. Only `normalizeContext()` produces this type, so a raw
 * `Context` cannot reach provider code by accident.
 */
export type TranscriptContext = {
	messages: Message[];
	readonly [transcriptContextBrand]: true;
};

/**
 * Event protocol for AssistantMessageEventStream.
 *
 * Successful streams emit `start` before partial updates and terminate with `done`. A stream may
 * terminate directly with `error` when request setup fails before generation starts; after
 * `start`, failures also terminate with `error`. Updates and `done` must never appear before
 * `start`.
 *
 * `partial` is the shared live response-so-far helper, not an event-time snapshot. Text and
 * thinking blocks are empty when their `*_start` event is emitted and grow only through their
 * `*_delta` events until the authoritative `*_end`.
 */
export type AssistantMessageEvent =
	| { type: "start"; partial: AssistantMessage }
	| { type: "text_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "text_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "text_end"; contentIndex: number; content: string; partial: AssistantMessage }
	| { type: "thinking_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "thinking_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "thinking_end"; contentIndex: number; content: string; partial: AssistantMessage }
	| { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "toolcall_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall; partial: AssistantMessage }
	| {
			type: "done";
			reason: Extract<StopReason, "stop" | "length" | "toolUse" | "deferred">;
			message: AssistantMessage;
	  }
	| { type: "error"; reason: Extract<StopReason, "aborted" | "error">; error: AssistantMessage };

export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ModelThinkingLevel = "off" | ThinkingLevel;
export type ModelInputModality = "text" | "image";

/** Provider value sent for each thinking level; null hides the level. */
export type ThinkingLevelMap = Partial<Record<ModelThinkingLevel, string | null>>;

export interface ModelCostRates {
	/** USD per million tokens. */
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export interface ModelCostTier extends ModelCostRates {
	/** Use this tier when total request input exceeds this token count. */
	inputTokensAbove: number;
}

export interface ModelCost extends ModelCostRates {
	imageOutput?: number;
	tiers?: ModelCostTier[];
}

/** Chat model: usable with the stream entry points. */
export interface Model<TApi extends Api = Api> {
	id: string;
	name: string;
	api: TApi;
	provider: ProviderId;
	baseUrl: string;
	input: ModelInputModality[];
	cost: ModelCost;
	headers?: Record<string, string>;
	/** Short note shown next to the model in model lists. */
	label?: string;
	/** Optional: chat is the default model type. */
	type?: "chat";
	reasoning: boolean;
	/** Maps thinking levels to provider/model-specific values. */
	thinkingLevelMap?: ThinkingLevelMap;
	contextWindow: number;
	maxTokens: number;
	/** Default sampling parameters for this model; per-request keys override these. */
	samplingParams?: SamplingParams;
}
