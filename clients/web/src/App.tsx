import { useState } from "react";
import { client } from "./client.ts";
import { useLoad } from "./hooks.ts";
import { Banner, Button } from "./ui.tsx";
import { CheckpointsScreen } from "./screens/CheckpointsScreen.tsx";
import { FilesScreen } from "./screens/FilesScreen.tsx";
import { GatewayScreen } from "./screens/GatewayScreen.tsx";
import { JobsScreen } from "./screens/JobsScreen.tsx";
import { RunScreen } from "./screens/RunScreen.tsx";
import { SessionsScreen } from "./screens/SessionsScreen.tsx";

const TABS = [
	{ id: "run", label: "Run" },
	{ id: "sessions", label: "Sessions" },
	{ id: "checkpoints", label: "Checkpoints" },
	{ id: "files", label: "Files" },
	{ id: "jobs", label: "Jobs" },
	{ id: "gateway", label: "Gateway" },
] as const;

type Tab = (typeof TABS)[number]["id"];

const params = new URLSearchParams(window.location.search);

/** The tab a link names as `?tab=`, so a screen can be opened and shared on its own. */
function initialTab(): Tab {
	const asked = params.get("tab");
	return TABS.some((entry) => entry.id === asked) ? (asked as Tab) : "run";
}

export function App() {
	const [tab, setTab] = useState<Tab>(initialTab);
	const [session, setSession] = useState(params.get("session") ?? "");
	const state = useLoad((signal) => client.state(signal), "state");

	return (
		<div className="mx-auto flex min-h-dvh max-w-6xl flex-col gap-3 p-3">
			<header className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-baseline gap-2">
					<h1 className="text-lg font-semibold tracking-tight">Anvil</h1>
					<span className="text-xs text-zinc-500">{state.data?.cwd}</span>
				</div>
				<div className="flex items-center gap-2 text-xs text-zinc-400">
					<span>{state.data?.model}</span>
					<span>·</span>
					<span>{state.data?.permissionMode}</span>
					<Button onClick={state.reload}>Refresh</Button>
				</div>
			</header>

			{state.error === undefined ? null : <Banner>{state.error}</Banner>}

			<nav className="flex flex-wrap gap-1">
				{TABS.map((entry) => (
					<button
						key={entry.id}
						type="button"
						onClick={() => setTab(entry.id)}
						className={`rounded px-3 py-1.5 text-xs font-medium transition ${
							tab === entry.id
								? "bg-amber-500 text-zinc-950"
								: "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
						}`}
					>
						{entry.label}
					</button>
				))}
			</nav>

			<main className="flex-1">
				{tab === "run" ? (
					<RunScreen state={state.data} onSession={setSession} initialRun={params.get("run") ?? undefined} />
				) : null}
				{tab === "sessions" ? <SessionsScreen session={session} onSession={setSession} /> : null}
				{tab === "checkpoints" ? <CheckpointsScreen session={session} onSession={setSession} /> : null}
				{tab === "files" ? <FilesScreen /> : null}
				{tab === "jobs" ? <JobsScreen /> : null}
				{tab === "gateway" ? <GatewayScreen /> : null}
			</main>
		</div>
	);
}
