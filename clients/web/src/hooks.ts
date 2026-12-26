import { useEffect, useRef, useState } from "react";

export interface Loaded<T> {
	data?: T;
	error?: string;
	loading: boolean;
	reload: () => void;
}

/**
 * Loads something from the control API whenever `key` changes, and again on demand. A load that is
 * still running when the key changes or the screen goes away is aborted, and its answer is dropped.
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
