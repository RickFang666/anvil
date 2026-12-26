import type { ReactNode } from "react";

export function Panel({
	title,
	actions,
	children,
}: {
	title?: ReactNode;
	actions?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/50">
			{title === undefined ? null : (
				<header className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
					<h2 className="text-sm font-medium text-zinc-200">{title}</h2>
					{actions}
				</header>
			)}
			<div className="p-3">{children}</div>
		</section>
	);
}

const TONES = {
	primary: "border-amber-500/60 bg-amber-500 text-zinc-950 hover:bg-amber-400",
	danger: "border-red-500/40 bg-red-500/10 text-red-200 hover:bg-red-500/20",
	ghost: "border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800",
} as const;

export function Button({
	children,
	onClick,
	disabled,
	tone = "ghost",
	type = "button",
}: {
	children: ReactNode;
	onClick?: () => void;
	disabled?: boolean;
	tone?: keyof typeof TONES;
	type?: "button" | "submit";
}) {
	return (
		<button
			type={type}
			onClick={onClick}
			disabled={disabled}
			className={`rounded border px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${TONES[tone]}`}
		>
			{children}
		</button>
	);
}

export function Banner({ tone = "error", children }: { tone?: "error" | "note"; children: ReactNode }) {
	const style =
		tone === "error"
			? "border-red-500/40 bg-red-500/10 text-red-200"
			: "border-zinc-700 bg-zinc-900 text-zinc-300";
	return <p className={`rounded border px-3 py-2 text-xs ${style}`}>{children}</p>;
}

export function Code({ children, className = "" }: { children: string; className?: string }) {
	return (
		<pre
			className={`overflow-auto rounded bg-zinc-950 p-2 font-mono text-xs leading-relaxed text-zinc-300 ${className}`}
		>
			{children}
		</pre>
	);
}

export function Empty({ children }: { children: ReactNode }) {
	return <p className="px-1 py-4 text-center text-xs text-zinc-500">{children}</p>;
}

export function Loading() {
	return <p className="px-1 py-4 text-center text-xs text-zinc-500">loading…</p>;
}

/** The state of a load, as every screen shows it: an error, a spinner, or the data. */
export function Loaded<T>({
	state,
	children,
}: {
	state: { data?: T; error?: string; loading: boolean };
	children: (data: T) => ReactNode;
}) {
	if (state.error !== undefined) return <Banner>{state.error}</Banner>;
	if (state.loading && state.data === undefined) return <Loading />;
	if (state.data === undefined) return <Empty>nothing yet</Empty>;
	return <>{children(state.data)}</>;
}

export function Field({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<label className="flex flex-col gap-1 text-xs text-zinc-400">
			<span>{label}</span>
			{children}
		</label>
	);
}

export const inputClass =
	"rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-amber-500";
