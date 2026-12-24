/**
 * Turns a wire protocol into the stream function the agent loop calls: transcript to canonical
 * request, canonical request to wire body, wire SSE back to canonical events, and canonical events
 * into an AssistantMessageEventStream.
 */

import type {
	Api,
	AssistantMessage,
	AssistantMessageEventStream,
	FetchFunction,
	Model,
	ModelCost,
	SimpleStreamOptions,
	TranscriptContext,
	Usage,
} from "../types.ts";
import { mergeClientIdentity, ANVIL_ATTRIBUTION, getIdentityHeaders } from "../identity.ts";
import { AssistantMessageEventStream as EventStream } from "../vendor/event-stream.ts";
import { ToolCallArgumentsStream } from "../vendor/streaming-json.ts";
import { transcriptToCanonical, type CanonicalProviderOptions, type CanonicalRequest, type CanonicalStreamEvent, type CanonicalUsage } from "../canonical.ts";
import {
	DEFAULT_MAX_RETRIES,
	isRetryableError,
	isRetryableStatus,
	retryDelayMs,
	waitFor,
	type RetryOptions,
} from "../retry.ts";
import {
	authHeaders,
	upstreamAdapter,
	type UpstreamAdapter,
	type UpstreamProtocolId,
	type WireAuth,
} from "../wire/registry.ts";

/** The upstream wire protocols Anvil speaks. */
export type ClientProtocol = UpstreamProtocolId;

export interface StreamFnOptions {
	/** How the API key is presented. Default: the protocol's own way. */
	auth?: WireAuth;
	/** Headers merged into every request. */
	headers?: Record<string, string>;
	/** Settings of the upstream's own protocol; the protocols that lack them ignore them. */
	providerOptions?: CanonicalProviderOptions;
}

/** Structurally the agent loop's `StreamFn`, without depending on the package that declares it. */
export type WireStreamFn = (
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

type Content = AssistantMessage["content"][number];

/** A stream function for an upstream protocol. */
export function createStreamFn(protocol: ClientProtocol, options: StreamFnOptions = {}): WireStreamFn {
	return (model, context, streamOptions) => {
		const stream = new EventStream();
		void run(protocol, options, model, context, streamOptions, stream);
		return stream;
	};
}

async function run(
	protocol: ClientProtocol,
	options: StreamFnOptions,
	model: Model<Api>,
	context: TranscriptContext,
	streamOptions: SimpleStreamOptions | undefined,
	stream: AssistantMessageEventStream,
): Promise<void> {
	const adapter = upstreamAdapter(protocol);
	const writer = new AssistantStreamWriter(stream, model);
	try {
		const request = transcriptToCanonical(context, {
			model: model.id,
			stream: true,
			maxTokens: streamOptions?.maxTokens ?? model.maxTokens,
			cacheRetention: streamOptions?.cacheRetention ?? "short",
			...(streamOptions?.sessionId === undefined ? {} : { cacheKey: streamOptions.sessionId }),
			...(streamOptions?.temperature === undefined ? {} : { temperature: streamOptions.temperature }),
			...(streamOptions?.reasoning === undefined ? {} : { reasoning: streamOptions.reasoning }),
			...(streamOptions?.toolChoice === undefined ? {} : { toolChoice: streamOptions.toolChoice }),
			...(options.providerOptions === undefined ? {} : { providerOptions: options.providerOptions }),
		});
		const fetchFn = streamOptions?.fetch ?? globalThis.fetch;
		const sent = await send(
			fetchFn,
			adapter.url(model.baseUrl, request),
			{
				method: "POST",
				headers: buildHeaders(adapter, options, model, streamOptions, request),
				body: JSON.stringify(adapter.buildBody(request)),
				...(streamOptions?.signal === undefined ? {} : { signal: streamOptions.signal }),
			},
			model,
			streamOptions,
		);
		if (sent.response === undefined) {
			writer.fail(sent.failure, sent.aborted);
			return;
		}
		const response = sent.response;
		for await (const event of adapter.stream(response.body as ReadableStream<Uint8Array>)) {
			writer.handle(event);
		}
		writer.finishIfPending();
	} catch (error) {
		writer.fail(error instanceof Error ? error.message : String(error), streamOptions?.signal?.aborted === true);
	}
}

type SendResult = { response: Response; failure?: undefined } | { response?: undefined; failure: string; aborted: boolean };

/**
 * One request, retried while the provider is rate limiting or failing: the body is only read once a
 * response is usable, so nothing a consumer has already seen is ever replayed.
 */
async function send(
	fetchFn: FetchFunction,
	url: string,
	init: RequestInit,
	model: Model<Api>,
	options: SimpleStreamOptions | undefined,
): Promise<SendResult> {
	const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
	const retryOptions: RetryOptions = {
		...(options?.maxRetryDelayMs === undefined ? {} : { maxRetryDelayMs: options.maxRetryDelayMs }),
	};
	for (let attempt = 0; ; attempt++) {
		let response: Response;
		try {
			response = await fetchFn(url, init);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const delayMs =
				attempt < maxRetries && isRetryableError(error, options?.signal)
					? retryDelayMs(attempt + 1, retryOptions)
					: undefined;
			if (delayMs === undefined) return { failure: message, aborted: options?.signal?.aborted === true };
			await options?.onRetry?.(
				{ attempt: attempt + 1, maxRetries, delayMs, reason: "network", error: message },
				model,
			);
			await waitFor(delayMs, options?.signal);
			continue;
		}
		await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers) }, model);
		if (response.ok && response.body !== null) return { response };
		const text = await response.text().catch(() => "");
		const delayMs =
			attempt < maxRetries && isRetryableStatus(response.status)
				? retryDelayMs(attempt + 1, { ...retryOptions, headers: response.headers })
				: undefined;
		if (delayMs === undefined) return { failure: `HTTP ${response.status}: ${text.slice(0, 2000)}`, aborted: false };
		await options?.onRetry?.(
			{ attempt: attempt + 1, maxRetries, delayMs, reason: "status", status: response.status },
			model,
		);
		await waitFor(delayMs, options?.signal);
	}
}

function buildHeaders(
	adapter: UpstreamAdapter,
	options: StreamFnOptions,
	model: Model<Api>,
	streamOptions: SimpleStreamOptions | undefined,
	request: CanonicalRequest,
): Record<string, string> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		accept: "text/event-stream",
		...adapter.headers(request),
		...options.headers,
	};
	if (streamOptions?.apiKey !== undefined) {
		Object.assign(headers, authHeaders(options.auth ?? adapter.auth, streamOptions.apiKey));
	}
	const identity = mergeClientIdentity({ attribution: ANVIL_ATTRIBUTION }, streamOptions?.identity);
	for (const [key, value] of Object.entries({
		...getIdentityHeaders({ provider: model.provider, baseUrl: model.baseUrl }, identity),
		...model.headers,
	})) {
		if (value !== undefined && value !== null) headers[key] = value;
	}
	for (const [key, value] of Object.entries(streamOptions?.headers ?? {})) {
		if (value === null) delete headers[key];
		else headers[key] = value;
	}
	return headers;
}

function toUsage(usage: CanonicalUsage, cost: ModelCost): Usage {
	const input = usage.inputTokens;
	const output = usage.outputTokens;
	const cacheRead = usage.cacheReadTokens ?? 0;
	const cacheWrite = usage.cacheWriteTokens ?? 0;
	const perMillion = (tokens: number, rate: number): number => (tokens / 1_000_000) * rate;
	const costInput = perMillion(input, cost.input);
	const costOutput = perMillion(output, cost.output);
	const costCacheRead = perMillion(cacheRead, cost.cacheRead);
	const costCacheWrite = perMillion(cacheWrite, cost.cacheWrite);
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: usage.totalTokens > 0 ? usage.totalTokens : input + output,
		cost: {
			input: costInput,
			output: costOutput,
			cacheRead: costCacheRead,
			cacheWrite: costCacheWrite,
			total: costInput + costOutput + costCacheRead + costCacheWrite,
		},
	};
}

/**
 * Feeds canonical stream events into an assistant event stream. One live partial message backs every
 * event, as the event protocol requires, so consumers that keep the reference see it grow.
 */
class AssistantStreamWriter {
	readonly #stream: AssistantMessageEventStream;
	readonly #model: Model<Api>;
	readonly #partial: AssistantMessage;
	readonly #positions = new Map<number, number>();
	readonly #arguments = new Map<number, ToolCallArgumentsStream>();
	#started = false;
	#closed = false;

	constructor(stream: AssistantMessageEventStream, model: Model<Api>) {
		this.#stream = stream;
		this.#model = model;
		this.#partial = {
			role: "assistant",
			content: [],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: toUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }, model.cost),
			stopReason: "pending",
			timestamp: Date.now(),
		};
	}

	handle(event: CanonicalStreamEvent): void {
		if (this.#closed) return;
		if (event.type === "start") {
			this.#started = true;
			if (event.id.length > 0) this.#partial.responseId = event.id;
			if (event.model.length > 0) this.#partial.responseModel = event.model;
			this.#stream.push({ type: "start", partial: this.#partial });
			return;
		}
		this.#ensureStarted();
		switch (event.type) {
			case "text_start": {
				const { position } = this.#ensure(event.index, () => ({ type: "text", text: "" }));
				this.#stream.push({ type: "text_start", contentIndex: position, partial: this.#partial });
				return;
			}
			case "text_delta": {
				const { block, position } = this.#ensure(event.index, () => ({ type: "text", text: "" }));
				if (block.type === "text") block.text += event.delta;
				this.#stream.push({
					type: "text_delta",
					contentIndex: position,
					delta: event.delta,
					partial: this.#partial,
				});
				return;
			}
			case "text_end": {
				const { block, position } = this.#ensure(event.index, () => ({ type: "text", text: "" }));
				this.#stream.push({
					type: "text_end",
					contentIndex: position,
					content: block.type === "text" ? block.text : "",
					partial: this.#partial,
				});
				return;
			}
			case "reasoning_start": {
				const { position } = this.#ensure(event.index, () => ({ type: "thinking", thinking: "" }));
				this.#stream.push({ type: "thinking_start", contentIndex: position, partial: this.#partial });
				return;
			}
			case "reasoning_delta": {
				const { block, position } = this.#ensure(event.index, () => ({ type: "thinking", thinking: "" }));
				if (block.type === "thinking") block.thinking += event.delta;
				this.#stream.push({
					type: "thinking_delta",
					contentIndex: position,
					delta: event.delta,
					partial: this.#partial,
				});
				return;
			}
			case "reasoning_end": {
				const { block, position } = this.#ensure(event.index, () => ({ type: "thinking", thinking: "" }));
				this.#stream.push({
					type: "thinking_end",
					contentIndex: position,
					content: block.type === "thinking" ? block.thinking : "",
					partial: this.#partial,
				});
				return;
			}
			case "toolcall_start": {
				const { position } = this.#ensure(event.index, () => ({
					type: "toolCall",
					id: event.id,
					name: event.name,
					arguments: {},
				}));
				this.#arguments.set(event.index, new ToolCallArgumentsStream());
				this.#stream.push({ type: "toolcall_start", contentIndex: position, partial: this.#partial });
				return;
			}
			case "toolcall_delta": {
				const { block, position } = this.#ensure(event.index, () => ({
					type: "toolCall",
					id: `call_${event.index}`,
					name: "",
					arguments: {},
				}));
				let argumentsStream = this.#arguments.get(event.index);
				if (argumentsStream === undefined) {
					argumentsStream = new ToolCallArgumentsStream();
					this.#arguments.set(event.index, argumentsStream);
				}
				const partialArguments = argumentsStream.append(event.delta);
				if (block.type === "toolCall") block.arguments = partialArguments;
				this.#stream.push({
					type: "toolcall_delta",
					contentIndex: position,
					delta: event.delta,
					partial: this.#partial,
				});
				return;
			}
			case "toolcall_end": {
				const { block, position } = this.#ensure(event.index, () => ({
					type: "toolCall",
					id: `call_${event.index}`,
					name: "",
					arguments: {},
				}));
				if (block.type !== "toolCall") return;
				const argumentsStream = this.#arguments.get(event.index);
				if (argumentsStream !== undefined) {
					const finalized = argumentsStream.finish();
					block.arguments = finalized.arguments;
					if (finalized.argumentsError !== undefined) block.argumentsError = finalized.argumentsError;
					this.#arguments.delete(event.index);
				}
				this.#stream.push({
					type: "toolcall_end",
					contentIndex: position,
					toolCall: block,
					partial: this.#partial,
				});
				return;
			}
			case "usage":
				this.#partial.usage = toUsage(event.usage, this.#model.cost);
				return;
			case "finish":
				this.#close(event.reason === "error" ? "error" : event.reason, event.error);
				return;
		}
	}

	/** Terminate a stream whose upstream ended without a finish event. */
	finishIfPending(): void {
		this.#close("stop");
	}

	fail(message: string, aborted: boolean): void {
		this.#close(aborted ? "aborted" : "error", message);
	}

	#ensureStarted(): void {
		if (this.#started) return;
		this.#started = true;
		this.#stream.push({ type: "start", partial: this.#partial });
	}

	#ensure(index: number, create: () => Content): { block: Content; position: number } {
		const existing = this.#positions.get(index);
		if (existing !== undefined) return { block: this.#partial.content[existing], position: existing };
		const position = this.#partial.content.length;
		this.#positions.set(index, position);
		const block = create();
		this.#partial.content.push(block);
		return { block, position };
	}

	#close(reason: "stop" | "length" | "toolUse" | "error" | "aborted", error?: string): void {
		if (this.#closed) return;
		this.#closed = true;
		if (reason === "error" || reason === "aborted") {
			this.#partial.stopReason = reason;
			this.#partial.errorMessage = error ?? "upstream error";
			this.#stream.push({ type: "error", reason, error: this.#partial });
			return;
		}
		this.#partial.stopReason = reason;
		this.#stream.push({ type: "done", reason, message: this.#partial });
	}
}
