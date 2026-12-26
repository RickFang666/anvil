import type { SessionMatch } from "@anvil-agent/client-api";
import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { messageOf, pretty, useLoad } from "../hooks.ts";
import { Banner, Button, Code, Empty, inputClass, Loaded, Panel } from "../ui.tsx";

export function SessionsScreen({
	session,
	onSession,
}: {
	session: string;
	onSession: (id: string) => void;
}) {
	const [query, setQuery] = useState("");
	const [matches, setMatches] = useState<SessionMatch[] | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [events, setEvents] = useState<unknown[]>([]);
	const list = useLoad((signal) => client.sessions(signal), "sessions");
	const usage = useLoad(
		(signal) => (session === "" ? Promise.resolve(null) : client.sessionUsage(session, signal)),
		`usage:${session}`,
	);
	const todos = useLoad(
		(signal) => (session === "" ? Promise.resolve([]) : client.sessionTodos(session, signal)),
		`todos:${session}`,
	);
	const delegations = useLoad(
		(signal) =>
			session === ""
				? Promise.resolve({ records: [], pending: [] })
				: client.sessionDelegations(session, signal),
		`delegations:${session}`,
	);

	useEffect(() => {
		setEvents([]);
		if (session === "") return;
		const controller = new AbortController();
		void client
			.followSession(
				session,
				0,
				(event) => setEvents((current) => [...current.slice(-199), event]),
				controller.signal,
			)
			.catch(() => undefined);
		return () => controller.abort();
	}, [session]);

	const search = async (): Promise<void> => {
		setError(undefined);
		if (query.trim().length === 0) {
			setMatches(undefined);
			return;
		}
		try {
			setMatches(await client.searchSessions(query));
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	return (
		<div className="grid gap-3 lg:grid-cols-[20rem_1fr]">
			<Panel
				title="Sessions"
				actions={
					<Button onClick={list.reload} disabled={list.loading}>
						Refresh
					</Button>
				}
			>
				<form
					className="mb-2 flex gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						void search();
					}}
				>
					<input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="search transcripts"
						className={`${inputClass} flex-1`}
					/>
					<Button type="submit">Search</Button>
				</form>
				{error === undefined ? null : <Banner>{error}</Banner>}

				{matches === undefined ? (
					<Loaded state={list}>
						{(sessions) =>
							sessions.length === 0 ? (
								<Empty>no sessions yet</Empty>
							) : (
								<ul className="flex flex-col gap-1">
									{sessions.map((entry) => (
										<li key={entry.id}>
											<button
												type="button"
												onClick={() => onSession(entry.id)}
												className={`w-full rounded border px-2 py-1.5 text-left text-xs transition ${
													entry.id === session
														? "border-amber-500/60 bg-amber-500/10"
														: "border-zinc-800 hover:bg-zinc-900"
												}`}
											>
												<p className="truncate text-zinc-200">{entry.title ?? entry.id}</p>
												<p className="text-[11px] text-zinc-500">
													{entry.messages} messages · {new Date(entry.updatedAt).toLocaleString()}
												</p>
											</button>
										</li>
									))}
								</ul>
							)
						}
					</Loaded>
				) : matches.length === 0 ? (
					<Empty>nothing matched</Empty>
				) : (
					<ul className="flex flex-col gap-1">
						{matches.map((match) => (
							<li key={`${match.sessionId}:${match.entryId}`}>
								<button
									type="button"
									onClick={() => onSession(match.sessionId)}
									className="w-full rounded border border-zinc-800 px-2 py-1.5 text-left text-xs transition hover:bg-zinc-900"
								>
									<p className="truncate text-zinc-200">{match.snippet}</p>
									<p className="text-[11px] text-zinc-500">
										{match.role} · {match.title ?? match.sessionId}
									</p>
								</button>
							</li>
						))}
					</ul>
				)}
			</Panel>

			<div className="flex flex-col gap-3">
				{session === "" ? (
					<Panel title="Session">
						<Empty>pick a session</Empty>
					</Panel>
				) : (
					<>
						<Panel title={`Session · ${session}`}>
							<div className="grid gap-3 sm:grid-cols-2">
								<div>
									<h3 className="mb-1 text-xs text-zinc-500">usage</h3>
									<Loaded state={usage}>
										{(value) => (value === null ? <Empty>no answers yet</Empty> : <Code>{pretty(value)}</Code>)}
									</Loaded>
								</div>
								<div>
									<h3 className="mb-1 text-xs text-zinc-500">todos</h3>
									<Loaded state={todos}>
										{(items) =>
											items.length === 0 ? (
												<Empty>no todos</Empty>
											) : (
												<ul className="flex flex-col gap-1 text-xs">
													{items.map((item, index) => (
														<li key={index} className="flex gap-2">
															<span className="text-zinc-500">{item.status}</span>
															<span className="text-zinc-200">{item.content}</span>
														</li>
													))}
												</ul>
											)
										}
									</Loaded>
								</div>
							</div>
						</Panel>

						<Panel title="Delegations">
							<Loaded state={delegations}>
								{(value) => (
									<div className="grid gap-3 sm:grid-cols-2">
										<div>
											<h3 className="mb-1 text-xs text-zinc-500">records</h3>
											{value.records.length === 0 ? <Empty>none</Empty> : <Code>{pretty(value.records)}</Code>}
										</div>
										<div>
											<h3 className="mb-1 text-xs text-zinc-500">pending</h3>
											{value.pending.length === 0 ? <Empty>none</Empty> : <Code>{pretty(value.pending)}</Code>}
										</div>
									</div>
								)}
							</Loaded>
						</Panel>

						<Panel title={`Events · ${events.length}`}>
							{events.length === 0 ? (
								<Empty>no events yet</Empty>
							) : (
								<Code className="max-h-96">{pretty(events)}</Code>
							)}
						</Panel>
					</>
				)}
			</div>
		</div>
	);
}
