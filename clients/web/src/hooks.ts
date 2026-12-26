import { useEffect, useRef, useState } from "react";
import type { GitStatus, TranscriptUsage } from "@anvil-agent/client-api";
import { client } from "./client.ts";

export interface Loaded<T> {
	data?: T;
	error?: string;
	loading: boolean;
	reload: () => void;
}

/**
 * Loads something from the control API whenever `key` changes, and again on demand. A load that is
 * still running when the key changes or the panel goes away is aborted, and its answer is dropped.
 */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, key: string): Loaded<T> {
	const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
	const [tick, setTick] = useState(0);
	const loadRef = useRef(load);
	loadRef.current = load;

	useEffect(() => {
		const controller = new AbortController();
		setState({ loading: true });
		loadRef.current(controller.signal).then(
			(data) => {
				if (!controller.signal.aborted) setState({ data, loading: false });
			},
			(error: unknown) => {
				if (!controller.signal.aborted) {
					setState({ error: error instanceof Error ? error.message : String(error), loading: false });
				}
			},
		);
		return () => controller.abort();
	}, [key, tick]);

	return { ...state, reload: () => setTick((value) => value + 1) };
}

/**
 * The git status of the open session (or of the workspace when no session is open). Reads again when
 * the session, `refreshKey` or `reload()` changes; a server that has no git route leaves it undefined.
 */
export function useGitStatus(
	sessionId: string | undefined,
	refreshKey = "",
): { status?: GitStatus; reload: () => void } {
	const [status, setStatus] = useState<GitStatus>();
	const [tick, setTick] = useState(0);
	const lastSession = useRef<string | undefined>(undefined);

	useEffect(() => {
		if (lastSession.current !== sessionId) {
			lastSession.current = sessionId;
			setStatus(undefined);
		}
		let cancelled = false;
		const controller = new AbortController();
		client.gitStatus(sessionId, controller.signal).then(
			(next) => {
				if (!cancelled) setStatus(next);
			},
			() => {
				if (!cancelled) setStatus(undefined);
			},
		);
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [sessionId, refreshKey, tick]);

	return { status, reload: () => setTick((value) => value + 1) };
}

/** How often the context meter asks for fresh usage while a run is at work. */
const USAGE_POLL_MS = 3_000;

/**
 * What the open session's transcript spent, from `GET /api/sessions/:id/usage`. Polls while a run is
 * live so the context meter moves as the session grows; undefined until there is usage to show.
 */
export function useSessionUsage(sessionId: string | undefined, live: boolean): TranscriptUsage | undefined {
	const [usage, setUsage] = useState<TranscriptUsage | undefined>(undefined);
	const lastSession = useRef<string | undefined>(undefined);

	useEffect(() => {
		if (lastSession.current !== sessionId) {
			lastSession.current = sessionId;
			setUsage(undefined);
		}
		if (sessionId === undefined) return;
		let cancelled = false;
		const controller = new AbortController();
		const load = (): void => {
			client.sessionUsage(sessionId, controller.signal).then(
				(next) => {
					if (!cancelled) setUsage(next ?? undefined);
				},
				() => undefined,
			);
		};
		load();
		if (!live) {
			return () => {
				cancelled = true;
				controller.abort();
			};
		}
		const timer = window.setInterval(load, USAGE_POLL_MS);
		return () => {
			cancelled = true;
			controller.abort();
			window.clearInterval(timer);
		};
	}, [sessionId, live]);

	return usage;
}

/** Copies text, falling back to a hidden selection where the async clipboard is not available. */
export async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText !== undefined) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// An insecure origin or a denied permission falls through to the selection-based copy.
	}
	try {
		const area = document.createElement("textarea");
		area.value = text;
		area.setAttribute("readonly", "");
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		const ok = document.execCommand("copy");
		area.remove();
		return ok;
	} catch {
		return false;
	}
}

/** Whether two directories name the same place, whatever separators or letter case the platform uses. */
export function samePath(left: string, right: string): boolean {
	const clean = (value: string): string => value.replace(/[\\/]+$/, "").replace(/\\/g, "/");
	const a = clean(left);
	const b = clean(right);
	if (a === b) return true;
	// Windows paths (a drive letter or a backslash) are case-insensitive.
	const windows = /^[A-Za-z]:/.test(a) || left.includes("\\") || right.includes("\\");
	return windows && a.toLowerCase() === b.toLowerCase();
}

/** The Tauri command the desktop shell answers with a folder path, or null when the picker is cancelled. */
type TauriWindow = Window & {
	__TAURI__?: { core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> } };
};

/** Whether the desktop shell's native folder picker is available (false in a browser). */
export function hasFolderPicker(): boolean {
	return typeof (window as TauriWindow).__TAURI__?.core?.invoke === "function";
}

/**
 * Opens the desktop shell's native folder picker and resolves to the chosen folder, or undefined
 * in a browser (where there is no picker) or when the person cancels.
 */
export async function pickFolder(): Promise<string | undefined> {
	const invoke = (window as TauriWindow).__TAURI__?.core?.invoke;
	if (typeof invoke !== "function") return undefined;
	const picked = await invoke("pick_folder");
	return typeof picked === "string" && picked.trim() !== "" ? picked.trim() : undefined;
}

/** The parent folder of a path, or "" when it has none (a drive root or a bare name). */
export function parentDir(path: string): string {
	const clean = path.replace(/[\\/]+$/, "");
	const cut = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
	if (cut < 0) return "";
	// Keep "C:\" whole rather than turning it into "C:".
	const parent = clean.slice(0, cut);
	return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

/** The message of anything that was thrown, for a banner. */
export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** JSON as a screen shows it: indented, and cut where a screen stops being useful. */
export function pretty(value: unknown, limit = 4000): string {
	let text: string;
	try {
		text = JSON.stringify(value, null, 2) ?? "null";
	} catch {
		return "unserializable";
	}
	return text.length > limit ? `${text.slice(0, limit)}\n…` : text;
}
