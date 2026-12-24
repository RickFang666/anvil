/**
 * Build a provider endpoint URL from a base URL. A base URL that already names the API version
 * (`https://api.anthropic.com/v1`, `https://ark.example.com/api/v3`,
 * `https://generativelanguage.googleapis.com/v1beta`) gets only the endpoint appended; any other
 * base gets `/v1` first.
 */

export function endpointUrl(baseUrl: string, endpoint: string): string {
	const trimmed = baseUrl.replace(/\/+$/, "");
	const versioned = /\/v\d+(?:[a-z][a-z0-9]*)?$/i.test(trimmed);
	return `${trimmed}${versioned ? "" : "/v1"}/${endpoint}`;
}
