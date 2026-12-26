import type { Approval, Ask, RunEvent, ServerState } from "@anvil-agent/client-api";
import { useCallback, useEffect, useRef, useState } from "react";
import { client } from "../client.ts";
import { messageOf, pretty, useLoad } from "../hooks.ts";
import { Banner, Button, Code, Empty, Field, inputClass, Loaded, Panel } from "../ui.tsx";

type Row =
	| { id: string; kind: "text"; text: string; open: boolean }
	| {
			id: string;
			kind: "tool";
			callId: string;
			name: string;
			args: unknown;
			result?: unknown;
			isError?: boolean;
			durationMs?: number;
	  }
	| { id: string; kind: "domain"; type: string; event: unknown }
	| { id: string; kind: "approval"; approval: Approval; decision?: "allow" | "deny" }
	| { id: string; kind: "ask"; ask: Ask; answer?: string; done: boolean }
	| { id: string; kind: "result"; result: unknown }
	| { id: string; kind: "error"; message: string };

/** Ends the run of text a model is still writing, so the next piece starts a row of its own. */
function closeText(rows: Row[]): Row[] {
	const last = rows[rows.length - 1];
	if (last?.kind !== "text" || !last.open) return rows;
	return [...rows.slice(0, -1), { ...last, open: false }];
}

function add(rows: Row[], row: Row): Row[] {
	return [...closeText(rows), row];
}

/** Domain events the transcript already shows as a row of their own. */
const HIDDEN_DOMAINS = new Set([
	"run.started",
	"run.finished",
	"session.entry",
	"tool.started",
	"tool.finished",
	"ask.requested",
]);

/** Closes the question a run was held up on, so a replayed run does not ask it again. */
function answered(rows: Row[], event: unknown): Row[] {
	const value = typeof event === "object" && event !== null ? (event as { answer?: unknown }).answer : undefined;
	const answer = typeof value === "string" ? value : "";
	let at = rows.length - 1;
	while (at >= 0) {
		const row = rows[at];
		if (row.kind === "ask" && !row.done) break;
		at -= 1;
	}
	if (at < 0) return rows;
	return rows.map((row, index) => (index === at && row.kind === "ask" ? { ...row, answer, done: true } : row));
}

function apply(rows: Row[], event: RunEvent, seq: number): Row[] {
	switch (event.kind) {
		case "text": {
			const last = rows[rows.length - 1];
			if (last?.kind === "text" && last.open) {
				return [...rows.slice(0, -1), { ...last, text: last.text + event.delta }];
			}
			return [...rows, { id: `t${seq}`, kind: "text", text: event.delta, open: true }];
		}
		case "tool-start":
			return add(rows, { id: `s${seq}`, kind: "tool", callId: event.toolCallId, name: event.toolName, args: event.args });
		case "tool-end":
			return rows.map((row) =>
				row.kind === "tool" && row.callId === event.toolCallId && row.result === undefined
					? {
							...row,
							result: event.result,
							isError: event.isError,
							...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
						}
					: row,
			);
		case "domain": {
			if (event.type === "ask.answered") return answered(rows, event.event);
			return HIDDEN_DOMAINS.has(event.type)
				? rows
				: add(rows, { id: `d${seq}`, kind: "domain", type: event.type, event: event.event });
		}
		case "approval":
			return add(rows, { id: `a${seq}`, kind: "approval", approval: event.approval });
		case "ask":
			return add(rows, { id: `q${seq}`, kind: "ask", ask: event.ask, done: false });
		case "result":
			return add(rows, { id: `r${seq}`, kind: "result", result: event.result });
		case "error":
			return add(rows, { id: `e${seq}`, kind: "error", message: event.message });
		case "end":
			return closeText(rows);
		case "approval-resolved":
		case "queue":
		case "gap":
			return rows;
		default:
			return add(rows, { id: `o${seq}`, kind: "domain", type: event.event, event: event.data });
	}
}

export function RunScreen({
	state,
	onSession,
	initialRun,
}: {
	state?: ServerState;
	onSession: (id: string) => void;
	initialRun?: string;
}) {
	const [prompt, setPrompt] = useState("");
	const [model, setModel] = useState("");
	const [mode, setMode] = useState("");
	const [runId, setRunId] = useState<string | undefined>(undefined);
	const [running, setRunning] = useState(false);
	const [rows, setRows] = useState<Row[]>([]);
	const [error, setError] = useState<string | undefined>(undefined);
	const follow = useRef<AbortController | undefined>(undefined);
	const runs = useLoad((signal) => client.runs(signal), "runs");

	const attach = useCallback(
		(id: string, since: number) => {
			follow.current?.abort();
			const controller = new AbortController();
			follow.current = controller;
			setRunId(id);
			setRows([]);
			setError(undefined);
			setRunning(true);
			void client
				.followRun(
					id,
					since,
					(event, seq) => {
						setRows((current) => apply(current, event, seq));
						if (event.kind !== "end") return;
						setRunning(false);
						if (event.sessionId !== undefined) onSession(event.sessionId);
					},
					controller.signal,
				)
				.then(
					() => setRunning(false),
					(cause: unknown) => {
						if (controller.signal.aborted) return;
						setRunning(false);
						setError(messageOf(cause));
					},
				);
		},
		[onSession],
	);

	useEffect(() => () => follow.current?.abort(), []);

	useEffect(() => {
		if (initialRun !== undefined) attach(initialRun, 0);
	}, [initialRun, attach]);

	const send = async (): Promise<void> => {
		if (prompt.trim().length === 0) return;
		setError(undefined);
		try {
			const started = await client.startRun({
				prompt,
				...(model.trim().length === 0 ? {} : { model: model.trim() }),
				...(mode.length === 0 ? {} : { permissionMode: mode }),
			});
			setPrompt("");
			attach(started.runId, 0);
			runs.reload();
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	const stop = async (): Promise<void> => {
		if (runId === undefined) return;
		try {
			await client.cancelRun(runId);
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	const decide = async (id: string, approval: string, decision: "allow" | "deny"): Promise<void> => {
		if (runId === undefined) return;
		try {
			await client.answerApproval(runId, approval, decision);
			setRows((current) =>
				current.map((row) => (row.kind === "approval" && row.approval.id === approval ? { ...row, decision } : row)),
			);
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	const answer = async (id: string, question: string, value: string | undefined): Promise<void> => {
		if (runId === undefined) return;
		try {
			await client.answerAsk(runId, question, value);
			setRows((current) =>
				current.map((row) =>
					row.kind === "ask" && row.ask.id === question ? { ...row, answer: value ?? "", done: true } : row,
				),
			);
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	return (
		<div className="grid gap-3 lg:grid-cols-[1fr_18rem]">
			<div className="flex flex-col gap-3">
				<Panel title="New run">
					<div className="flex flex-col gap-2">
						<textarea
							value={prompt}
							onChange={(event) => setPrompt(event.target.value)}
							rows={3}
							placeholder="What should the agent do?"
							className={`${inputClass} resize-y font-sans`}
						/>
						<div className="flex flex-wrap items-end gap-2">
							<Field label="Model">
								<input
									value={model}
									onChange={(event) => setModel(event.target.value)}
									placeholder={state?.model ?? "the server's model"}
									className={inputClass}
								/>
							</Field>
							<Field label="Permission">
								<select value={mode} onChange={(event) => setMode(event.target.value)} className={inputClass}>
									<option value="">{state?.permissionMode ?? "the server's mode"}</option>
									{(state?.permissionModes ?? []).map((entry) => (
										<option key={entry} value={entry}>
											{entry}
										</option>
									))}
								</select>
							</Field>
							<div className="flex gap-2">
								<Button tone="primary" onClick={() => void send()} disabled={running || prompt.trim().length === 0}>
									Send
								</Button>
								<Button tone="danger" onClick={() => void stop()} disabled={!running}>
									Stop
								</Button>
							</div>
						</div>
					</div>
				</Panel>

				{error === undefined ? null : <Banner>{error}</Banner>}

				<Panel title={runId === undefined ? "Transcript" : `Transcript · ${runId.slice(0, 8)}`}>
					{rows.length === 0 ? (
						<Empty>{running ? "the run is starting…" : "no run yet"}</Empty>
					) : (
						<div className="flex flex-col gap-2">
							{rows.map((row) => (
								<RowView
									key={row.id}
									row={row}
									onDecide={(approval, decision) => void decide(row.id, approval, decision)}
									onAnswer={(question, value) => void answer(row.id, question, value)}
								/>
							))}
						</div>
					)}
				</Panel>
			</div>

			<Panel
				title="Runs"
				actions={
					<Button onClick={runs.reload} disabled={runs.loading}>
						Refresh
					</Button>
				}
			>
				<Loaded state={runs}>
					{(list) =>
						list.length === 0 ? (
							<Empty>no runs yet</Empty>
						) : (
							<ul className="flex flex-col gap-1">
								{list.map((run) => (
									<li key={run.id}>
										<button
											type="button"
											onClick={() => attach(run.id, Math.max(0, run.firstSeq - 1))}
											className={`w-full rounded border px-2 py-1.5 text-left text-xs transition ${
												run.id === runId
													? "border-amber-500/60 bg-amber-500/10"
													: "border-zinc-800 hover:bg-zinc-900"
											}`}
										>
											<p className="truncate text-zinc-200">{run.prompt}</p>
											<p className="text-[11px] text-zinc-500">
												{run.status} · {new Date(run.startedAt).toLocaleTimeString()}
											</p>
										</button>
									</li>
								))}
							</ul>
						)
					}
				</Loaded>
			</Panel>
		</div>
	);
}

function RowView({
	row,
	onDecide,
	onAnswer,
}: {
	row: Row;
	onDecide: (approval: string, decision: "allow" | "deny") => void;
	onAnswer: (question: string, value: string | undefined) => void;
}) {
	switch (row.kind) {
		case "text":
			return <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-100">{row.text}</p>;
		case "tool":
			return (
				<details className="rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5 text-xs">
					<summary className="cursor-pointer text-zinc-300">
						<span className="font-mono">{row.name}</span>
						{row.result === undefined ? (
							<span className="ml-2 text-amber-400">running…</span>
						) : (
							<span className={`ml-2 ${row.isError === true ? "text-red-400" : "text-zinc-500"}`}>
								{row.isError === true ? "failed" : "done"}
								{row.durationMs === undefined ? "" : ` in ${row.durationMs} ms`}
							</span>
						)}
					</summary>
					<Code className="mt-2 max-h-64">{pretty(row.args)}</Code>
					{row.result === undefined ? null : <Code className="mt-2 max-h-64">{pretty(row.result)}</Code>}
				</details>
			);
		case "domain":
			return (
				<details className="px-1 text-xs text-zinc-500">
					<summary className="cursor-pointer">{row.type}</summary>
					<Code className="mt-1 max-h-48">{pretty(row.event)}</Code>
				</details>
			);
		case "approval":
			return (
				<div className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-xs">
					<p className="text-zinc-200">
						<span className="font-mono">{row.approval.tool}</span> wants to run
						{row.approval.effect === undefined ? "" : ` · ${row.approval.effect}`}
					</p>
					<Code className="mt-2 max-h-48">{pretty(row.approval.params)}</Code>
					{row.decision === undefined ? (
						<div className="mt-2 flex gap-2">
							<Button tone="primary" onClick={() => onDecide(row.approval.id, "allow")}>
								Allow
							</Button>
							<Button tone="danger" onClick={() => onDecide(row.approval.id, "deny")}>
								Deny
							</Button>
						</div>
					) : (
						<p className="mt-2 text-zinc-500">{row.decision}</p>
					)}
				</div>
			);
		case "ask":
			return <AskRow row={row} onAnswer={onAnswer} />;
		case "result":
			return (
				<details className="rounded border border-zinc-800 px-2 py-1.5 text-xs text-zinc-400">
					<summary className="cursor-pointer">result</summary>
					<Code className="mt-2 max-h-64">{pretty(row.result)}</Code>
				</details>
			);
		case "error":
			return <Banner>{row.message}</Banner>;
	}
}

function AskRow({
	row,
	onAnswer,
}: {
	row: Extract<Row, { kind: "ask" }>;
	onAnswer: (question: string, value: string | undefined) => void;
}) {
	const [value, setValue] = useState("");
	if (row.done) {
		return (
			<p className="rounded border border-zinc-800 px-2 py-1.5 text-xs text-zinc-400">
				{row.ask.question} — {row.answer === "" ? "no answer" : row.answer}
			</p>
		);
	}
	return (
		<div className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-xs">
			<p className="text-zinc-200">{row.ask.question}</p>
			{row.ask.choices === undefined ? null : (
				<div className="mt-2 flex flex-wrap gap-2">
					{row.ask.choices.map((choice) => (
						<Button key={choice} onClick={() => onAnswer(row.ask.id, choice)}>
							{choice}
						</Button>
					))}
				</div>
			)}
			<div className="mt-2 flex gap-2">
				<input
					value={value}
					onChange={(event) => setValue(event.target.value)}
					placeholder="your answer"
					className={`${inputClass} flex-1`}
				/>
				<Button tone="primary" onClick={() => onAnswer(row.ask.id, value)} disabled={value.length === 0}>
					Answer
				</Button>
				<Button onClick={() => onAnswer(row.ask.id, undefined)}>Skip</Button>
			</div>
		</div>
	);
}
