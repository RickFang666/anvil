/**
 * Checking that an outside agent can be started and speaks ACP: one handshake and one session, and
 * no prompt, so nothing is spent and nothing is done in the workspace.
 */

import type { OutsideAgentConfig } from "./agents.ts";
import { ACP_PROTOCOL_VERSION, AcpError, errorText, METHOD_NOT_FOUND } from "./connection.ts";
import { startAgentProcess } from "./process.ts";
import { recordOf } from "./record.ts";

const DEFAULT_TIMEOUT_MS = 20_000;

export interface OutsideAgentProbe {
	/** Whether the agent answered the handshake with the version Anvil speaks and opened a session. */
	ok: boolean;
	protocolVersion?: number;
	/** The agent's own name and version, when it reports them. */
	name?: string;
	version?: string;
	/** The sign-in methods it offers, when it offers any. */
	authMethods?: string[];
	/** Why the agent cannot be used, when it cannot. */
	error?: string;
}

export interface ProbeOutsideAgentInput {
	agent: OutsideAgentConfig;
	/** Directory the session is opened in. */
	cwd: string;
	logger?: (message: string) => void;
	/** How long each request may take before the agent counts as unresponsive. */
	timeoutMs?: number;
}

/** The answer to one request, or a failure once the agent has had its time. */
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error(`the agent did not answer ${what} within ${ms}ms`)), ms);
	});
	try {
		return await Promise.race([promise, late]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		// Whichever side lost the race must not surface later as an unhandled rejection.
		void promise.catch(() => undefined);
	}
}

export async function probeOutsideAgent(input: ProbeOutsideAgentInput): Promise<OutsideAgentProbe> {
	const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	let agent;
	try {
		agent = await startAgentProcess({
			agent: input.agent,
			cwd: input.cwd,
			handlers: {
				// A check runs no turn and serves nothing, so whatever an agent asks for is refused.
				async request(method) {
					throw new AcpError(METHOD_NOT_FOUND, `a check does not serve ${method}`);
				},
				notification() {},
			},
			...(input.logger === undefined ? {} : { logger: input.logger }),
		});
	} catch (error) {
		return { ok: false, error: errorText(error) };
	}

	try {
		const answer = recordOf(
			await within(
				agent.connection.request("initialize", {
					protocolVersion: ACP_PROTOCOL_VERSION,
					clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
				}),
				timeoutMs,
				"initialize",
			),
		);
		const protocolVersion = typeof answer.protocolVersion === "number" ? answer.protocolVersion : undefined;
		const info = recordOf(answer.agentInfo);
		const probe: OutsideAgentProbe = { ok: false };
		if (protocolVersion !== undefined) probe.protocolVersion = protocolVersion;
		if (typeof info.name === "string") probe.name = info.name;
		if (typeof info.version === "string") probe.version = info.version;
		if (Array.isArray(answer.authMethods)) {
			const methods = answer.authMethods
				.map((method) => recordOf(method).name)
				.filter((name): name is string => typeof name === "string");
			if (methods.length > 0) probe.authMethods = methods;
		}
		if (protocolVersion !== ACP_PROTOCOL_VERSION) {
			probe.error = `the agent speaks ACP version ${protocolVersion ?? "unknown"}, this client speaks ${ACP_PROTOCOL_VERSION}`;
			return probe;
		}
		const created = recordOf(
			await within(agent.connection.request("session/new", { cwd: input.cwd, mcpServers: [] }), timeoutMs, "session/new"),
		);
		if (typeof created.sessionId !== "string") {
			probe.error = "the agent opened no session";
			return probe;
		}
		probe.ok = true;
		return probe;
	} catch (error) {
		const tail = agent.stderr().trim();
		const reason = errorText(error);
		return { ok: false, error: tail === "" ? reason : `${reason}\n${tail.split("\n").slice(-5).join("\n")}` };
	} finally {
		await agent.stop();
	}
}
