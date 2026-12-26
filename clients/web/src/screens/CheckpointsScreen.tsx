import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { messageOf, useLoad } from "../hooks.ts";
import { Banner, Button, Code, Empty, inputClass, Loaded, Panel } from "../ui.tsx";

export function CheckpointsScreen({
	session,
	onSession,
}: {
	session: string;
	onSession: (id: string) => void;
}) {
	const [target, setTarget] = useState(session);
	const [error, setError] = useState<string | undefined>(undefined);
	useEffect(() => setTarget(session), [session]);

	const checkpoints = useLoad(
		(signal) => (target === "" ? Promise.resolve([]) : client.checkpoints(target, signal)),
		`checkpoints:${target}`,
	);
	const diffs = useLoad(
		(signal) => (target === "" ? Promise.resolve([]) : client.checkpointDiffs(target, signal)),
		`diffs:${target}`,
	);

	const undo = async (id?: string): Promise<void> => {
		setError(undefined);
		try {
			await client.undoCheckpoint(target, id);
			checkpoints.reload();
			diffs.reload();
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	return (
		<div className="flex flex-col gap-3">
			<Panel title="Session">
				<div className="flex flex-wrap gap-2">
					<input
						value={target}
						onChange={(event) => setTarget(event.target.value)}
						placeholder="session id"
						className={`${inputClass} flex-1`}
					/>
					<Button onClick={() => onSession(target)} disabled={target === ""}>
						Show
					</Button>
					<Button
						tone="danger"
						onClick={() => void undo()}
						disabled={target === "" || (checkpoints.data ?? []).length === 0}
					>
						Undo the newest
					</Button>
				</div>
				{error === undefined ? null : (
					<div className="mt-2">
						<Banner>{error}</Banner>
					</div>
				)}
			</Panel>

			<Panel title="Checkpoints">
				<Loaded state={checkpoints}>
					{(list) =>
						list.length === 0 ? (
							<Empty>nothing recorded</Empty>
						) : (
							<ul className="flex flex-col gap-1 text-xs">
								{list.map((entry) => (
									<li
										key={entry.id}
										className="flex items-center justify-between gap-2 rounded border border-zinc-800 px-2 py-1.5"
									>
										<span className="truncate text-zinc-200">
											{entry.path}
											<span className="text-zinc-500">
												{" "}
												· {entry.tool} · {entry.existed ? "edited" : "created"}
											</span>
										</span>
										<Button onClick={() => void undo(entry.id)}>Undo</Button>
									</li>
								))}
							</ul>
						)
					}
				</Loaded>
			</Panel>

			<Panel title="Changes">
				<Loaded state={diffs}>
					{(list) =>
						list.length === 0 ? (
							<Empty>no changes</Empty>
						) : (
							<div className="flex flex-col gap-2">
								{list.map((diff) => (
									<details key={diff.path} className="rounded border border-zinc-800 px-2 py-1.5 text-xs">
										<summary className="cursor-pointer text-zinc-200">
											{diff.path} <span className="text-emerald-400">+{diff.added}</span>{" "}
											<span className="text-red-400">-{diff.removed}</span>
										</summary>
										<Code className="mt-2 max-h-96">{diff.patch}</Code>
									</details>
								))}
							</div>
						)
					}
				</Loaded>
			</Panel>
		</div>
	);
}
