/**
 * Build a provider endpoint URL from a base URL. A base URL that already names the API version
 * (`https://api.anthropic.com/v1`, `https://ark.example.com/api/v3`) gets only the endpoint
 * appended; any other base gets `/v1` first.
 */

import type { WireEndpoint } from "./registry.ts";

export function endpointUrl(baseUrl: string, endpoint: WireEndpoint): string {
	const trimmed = baseUrl.replace(/\/+$/, "");
	const versioned = /\/v\d+$/.test(trimmed);
	return `${trimmed}${versioned ? "" : "/v1"}/${endpoint}`;
}
