import { useState } from "react";
import { client } from "../client.ts";
import { messageOf, useLoad } from "../hooks.ts";
import { Banner, Button, Code, Empty, Loaded, Panel } from "../ui.tsx";

export function JobsScreen() {
	const [selected, setSelected] = useState<string | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const jobs = useLoad((signal) => client.jobs(signal), "jobs");
	const schedule = useLoad((signal) => client.schedule(signal), "schedule");
	const log = useLoad(
		(signal) => (selected === undefined ? Promise.resolve(undefined) : client.jobLog(selected, signal)),
		`log:${selected ?? ""}`,
	);

	const cancel = async (id: string): Promise<void> => {
		setError(undefined);
		try {
			await client.cancelJob(id);
			jobs.reload();
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	return (
		<div className="grid gap-3 lg:grid-cols-[1fr_1fr]">
			<div className="flex flex-col gap-3">
				<Panel
					title="Jobs"
					actions={
						<Button onClick={jobs.reload} disabled={jobs.loading}>
							Refresh
						</Button>
					}
				>
					{error === undefined ? null : <Banner>{error}</Banner>}
					<Loaded state={jobs}>
						{(list) =>
							list.length === 0 ? (
								<Empty>no jobs</Empty>
							) : (
								<ul className="flex flex-col gap-1 text-xs">
									{list.map((job) => (
										<li
											key={job.id}
											className={`flex items-center justify-between gap-2 rounded border px-2 py-1.5 ${
												job.id === selected ? "border-amber-500/60 bg-amber-500/10" : "border-zinc-800"
											}`}
										>
											<button
												type="button"
												onClick={() => setSelected(job.id)}
												className="min-w-0 flex-1 text-left"
											>
												<p className="truncate text-zinc-200">{job.prompt}</p>
												<p className="text-[11px] text-zinc-500">
													{job.status}
													{job.alive ? " · running" : ""}
													{job.exitCode === undefined ? "" : ` · exit ${job.exitCode}`}
												</p>
											</button>
											<Button tone="danger" onClick={() => void cancel(job.id)} disabled={!job.alive}>
												Stop
											</Button>
										</li>
									))}
								</ul>
							)
						}
					</Loaded>
				</Panel>

				<Panel title="Schedule">
					<Loaded state={schedule}>
						{(value) =>
							value.entries.length === 0 ? (
								<Empty>nothing scheduled</Empty>
							) : (
								<ul className="flex flex-col gap-1 text-xs">
									{value.entries.map((entry) => (
										<li key={entry.id} className="rounded border border-zinc-800 px-2 py-1.5">
											<p className="text-zinc-200">{entry.id}</p>
											<p className="text-[11px] text-zinc-500">
												{entry.enabled ? "enabled" : "disabled"} · next {entry.nextRunAt}
											</p>
										</li>
									))}
								</ul>
							)
						}
					</Loaded>
				</Panel>
			</div>

			<Panel
				title={selected === undefined ? "Log" : `Log · ${selected}`}
				actions={
					<Button onClick={log.reload} disabled={selected === undefined || log.loading}>
						Refresh
					</Button>
				}
			>
				{selected === undefined ? (
					<Empty>pick a job</Empty>
				) : (
					<Loaded state={log}>
						{(value) =>
							value === undefined ? (
								<Empty>no log</Empty>
							) : (
								<>
									{value.truncated ? <Banner tone="note">the log was cut to its last part</Banner> : null}
									<Code className="mt-2 max-h-[32rem]">{value.log}</Code>
								</>
							)
						}
					</Loaded>
				)}
			</Panel>
		</div>
	);
}
