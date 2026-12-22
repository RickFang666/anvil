/** The JSON-RPC 2.0 envelope both directions of MCP are built on. */

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
	jsonrpc: "2.0";
	/** Absent for notifications, which are never answered. */
	id?: JsonRpcId;
	method: string;
	params?: unknown;
}

export interface JsonRpcError {
	code: number;
	message: string;
	data?: unknown;
}

export interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: JsonRpcId | null;
	result?: unknown;
	error?: JsonRpcError;
}

export const JSON_RPC_PARSE_ERROR = -32700;
export const JSON_RPC_INVALID_REQUEST = -32600;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INVALID_PARAMS = -32602;
export const JSON_RPC_INTERNAL_ERROR = -32603;

/** An error that carries the JSON-RPC code the peer should see. */
export class RpcError extends Error {
	code: number;

	constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

export function isRequest(value: unknown): value is JsonRpcRequest {
	if (value === null || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return record.jsonrpc === "2.0" && typeof record.method === "string";
}

export function isResponse(value: unknown): value is JsonRpcResponse {
	if (value === null || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return record.jsonrpc === "2.0" && ("result" in record || "error" in record);
}

export function success(id: JsonRpcId, result: unknown): JsonRpcResponse {
	return { jsonrpc: "2.0", id, result };
}

export function failure(id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse {
	return { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
