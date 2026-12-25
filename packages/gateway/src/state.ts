/**
 * What the gateway remembers between requests: which model each session is on, the model-switch
 * gates waiting for a client's approval, and what each account has spent. In memory only, unless a
 * ledger that replays its records from disk is handed in; a restart then keeps the spend and
 * forgets the rest.
 */

import {
	MAX_GATE_DIFF_BYTES,
	MAX_GATE_TEST_OUTPUT_BYTES,
	type ModelRef,
	type ModelSwitchGate,
} from "@anvil-agent/protocol";
import { UsageLedger } from "./usage.ts";

/** Cut text to a byte budget without splitting a UTF-8 sequence. */
function boundBytes(text: string, maxBytes: number): string {
	const buffer = Buffer.from(text, "utf8");
	if (buffer.byteLength <= maxBytes) return text;
	let end = maxBytes;
	while (end > 0 && (buffer[end] & 0b1100_0000) === 0b1000_0000) end--;
	return buffer.subarray(0, end).toString("utf8");
}

export class GatewayState {
	#sessions = new Map<string, ModelRef>();
	#gates = new Map<string, { sessionId: string; to: ModelRef }>();
	#gateCounter = 0;
	/** Every upstream attempt the ledger knows about, this run and any it replayed. */
	readonly usage: UsageLedger;

	constructor(usage: UsageLedger = new UsageLedger()) {
		this.usage = usage;
	}

	session(sessionId: string): ModelRef | undefined {
		return this.#sessions.get(sessionId);
	}

	record(sessionId: string, model: ModelRef): void {
		this.#sessions.set(sessionId, model);
	}

	/** Open a gate for a switch between providers. Only the bounded diff and test output travel with it. */
	createGate(sessionId: string, from: ModelRef, to: ModelRef, diff: string, failingTestOutput?: string): ModelSwitchGate {
		const gateId = `gate_${++this.#gateCounter}`;
		this.#gates.set(gateId, { sessionId, to });
		return {
			gateId,
			from,
			to,
			diff: boundBytes(diff, MAX_GATE_DIFF_BYTES),
			...(failingTestOutput === undefined
				? {}
				: { failingTestOutput: boundBytes(failingTestOutput, MAX_GATE_TEST_OUTPUT_BYTES) }),
			createdAt: Date.now(),
		};
	}

	/** The switch an approval authorizes, or undefined when the gate is unknown or belongs to another session. */
	approve(sessionId: string, gateId: string): ModelRef | undefined {
		const gate = this.#gates.get(gateId);
		if (gate === undefined || gate.sessionId !== sessionId) return undefined;
		this.#gates.delete(gateId);
		return gate.to;
	}
}
