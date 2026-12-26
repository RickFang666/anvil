/**
 * The models a run may name: what the gateway serves, and the one this UI was started with. The
 * gateway is asked, never required: without one, or when it does not answer, the model the server
 * already runs with is the one choice there is.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "../http.ts";
import type { ApiContext } from "./context.ts";

const TIMEOUT_MS = 5_000;

interface ModelChoice {
	id: string;
	provider: string;
	ownedBy: string;
}

export async function handleModels(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	if (url.pathname !== "/api/models") return false;
	if (req.method !== "GET") return false;

	const fallback: ModelChoice = { id: ctx.run.model, provider: "configured", ownedBy: "" };
	const base = ctx.run.gatewayUrl;
	if (base === undefined) {
		json(res, 200, { default: ctx.run.model, source: "configured", models: [fallback] });
		return true;
	}

	const models: ModelChoice[] = [];
	try {
		const response = await fetch(`${base.replace(/\/+$/, "")}/v1/models`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`the gateway answered ${response.status}`);
		const payload = (await response.json()) as { data?: { id?: unknown; owned_by?: unknown }[] };
		for (const entry of payload.data ?? []) {
			if (typeof entry.id !== "string" || entry.id.length === 0) continue;
			const ownedBy = typeof entry.owned_by === "string" ? entry.owned_by : "";
			models.push({ id: entry.id, provider: ownedBy, ownedBy });
		}
	} catch (error) {
		ctx.logger?.(`models: ${error instanceof Error ? error.message : String(error)}`);
		json(res, 200, { default: ctx.run.model, source: "configured", models: [fallback] });
		return true;
	}

	if (!models.some((model) => model.id === ctx.run.model)) models.unshift(fallback);
	json(res, 200, { default: ctx.run.model, source: "gateway", models });
	return true;
}
