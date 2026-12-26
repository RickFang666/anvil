import { useState } from "react";
import { client } from "../client.ts";
import { useLoad } from "../hooks.ts";
import { Button, Code, Empty, Loaded, Panel } from "../ui.tsx";

/** The workspace speaks paths with `/`, whatever the machine it runs on. */
function join(path: string, name: string): string {
	return path === "." || path === "" ? name : `${path.replace(/\/+$/, "")}/${name}`;
}

function parent(path: string): string {
	const parts = path.split("/").filter((part) => part.length > 0 && part !== ".");
	return parts.length <= 1 ? "." : parts.slice(0, -1).join("/");
}

export function FilesScreen() {
	const [path, setPath] = useState(".");
	const [opened, setOpened] = useState<string | undefined>(undefined);
	const listing = useLoad((signal) => client.files(path, signal), `files:${path}`);
	const file = useLoad(
		(signal) => (opened === undefined ? Promise.resolve(undefined) : client.file(opened, signal)),
		`file:${opened ?? ""}`,
	);

	return (
		<div className="grid gap-3 lg:grid-cols-[20rem_1fr]">
			<Panel
				title="Workspace"
				actions={
					<Button onClick={() => setPath(parent(path))} disabled={path === "."}>
						Up
					</Button>
				}
			>
				<p className="mb-2 truncate font-mono text-xs text-zinc-500">{path}</p>
				<Loaded state={listing}>
					{(value) =>
						value.entries.length === 0 ? (
							<Empty>empty</Empty>
						) : (
							<ul className="flex max-h-[32rem] flex-col gap-1 overflow-auto text-xs">
								{value.entries.map((entry) => (
									<li key={entry.name}>
										<button
											type="button"
											onClick={() =>
												entry.kind === "dir"
													? setPath(join(path, entry.name))
													: setOpened(join(path, entry.name))
											}
											className="flex w-full items-center justify-between gap-2 rounded border border-zinc-800 px-2 py-1 text-left transition hover:bg-zinc-900"
										>
											<span className={`truncate ${entry.kind === "dir" ? "text-amber-300" : "text-zinc-200"}`}>
												{entry.name}
											</span>
											<span className="text-[11px] text-zinc-500">
												{entry.kind === "dir" ? "dir" : entry.size === undefined ? "" : `${entry.size} B`}
											</span>
										</button>
									</li>
								))}
							</ul>
						)
					}
				</Loaded>
				{listing.data?.truncated === true ? (
					<p className="mt-2 text-[11px] text-zinc-500">the listing was cut</p>
				) : null}
			</Panel>

			<Panel
				title={opened ?? "File"}
				actions={
					<Button onClick={file.reload} disabled={opened === undefined || file.loading}>
						Refresh
					</Button>
				}
			>
				{opened === undefined ? (
					<Empty>pick a file</Empty>
				) : (
					<Loaded state={file}>
						{(value) =>
							value === undefined ? <Empty>no file</Empty> : <Code className="max-h-[32rem]">{value.text}</Code>
						}
					</Loaded>
				)}
			</Panel>
		</div>
	);
}
