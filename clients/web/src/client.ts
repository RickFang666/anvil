import { createClient, httpTransport, type ControlClient } from "@anvil-agent/client-api";

const params = new URLSearchParams(window.location.search);

/** Where the control API answers: the page's own origin, unless a shell points it somewhere else. */
export const base = params.get("server") ?? import.meta.env.VITE_ANVIL_BASE ?? "";

/** What the server was started with, when the page was opened as `/app/?token=…`. */
export const token = params.get("token") ?? import.meta.env.VITE_ANVIL_TOKEN ?? undefined;

export const client: ControlClient = createClient(
	httpTransport({ base, ...(token === undefined ? {} : { token }) }),
);
