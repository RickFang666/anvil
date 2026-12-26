import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square } from "lucide-react";
import type { MessageMode } from "@anvil-agent/client-api";
import { useStore } from "../store.ts";
import { AgentPicker } from "./AgentPicker.tsx";
import { Button, IconButton, Kbd, Segmented, Select } from "./ui.tsx";

const MAX_HEIGHT = 220;

const MODES: { id: MessageMode; label: string; title: string }[] = [
	{ id: "steer", label: "Steer", title: "Send into the run that is working now" },
	{ id: "followUp", label: "Follow-up", title: "Queue the message until the turn ends" },
];

/** Labels and tooltips for permission modes whose id alone does not say what they do. */
const PERMISSION_MODE_INFO: Record<string, { label: string; title: string }> = {
	plan: { label: "Plan", title: "Plan only — investigate and propose, no edits" },
};

/** Where a message is written: it starts a run, or steers the one that is already at work. */
export function Composer({ draft, onDraft }: { draft: string; onDraft: (value: string) => void }) {
	const running = useStore((state) => state.runId !== undefined);
	const send = useStore((state) => state.send);
	const stop = useStore((state) => state.stop);
	const models = useStore((state) => state.models);
	const model = useStore((state) => state.model);
	const setModel = useStore((state) => state.setModel);
	const agents = useStore((state) => state.agents);
	const agent = useStore((state) => state.agent);
	const permissionModes = useStore((state) => state.server?.permissionModes);
	const permissionMode = useStore((state) => state.permissionMode);
	const setPermissionMode = useStore((state) => state.setPermissionMode);
	const [mode, setMode] = useState<MessageMode>("steer");
	const ref = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const element = ref.current;
		if (element === null) return;
		element.style.height = "auto";
		element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
	}, [draft]);

	const submit = () => {
		const text = draft.trim();
		if (text === "") return;
		onDraft("");
		void send(text, running ? mode : undefined);
	};

	const modelIds = [...new Set([...(model === undefined ? [] : [model]), ...(models?.models ?? []).map((choice) => choice.id)])];
	const modes = [...new Set([...(permissionMode === undefined ? [] : [permissionMode]), ...(permissionModes ?? [])])];
	const permissionInfo = permissionMode === undefined ? undefined : PERMISSION_MODE_INFO[permissionMode];
	const sendLabel = running ? (mode === "steer" ? "Steer the run" : "Queue a follow-up") : "Send message";
	const placeholder = running
		? "Steer the run, or queue a follow-up…"
		: agent === undefined
			? "Ask Anvil to build, fix or explain…"
			: `Ask ${agent} to work in this workspace…`;

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-4 sm:px-6">
			<div className="relative rounded-2xl border border-line-strong/70 bg-surface-2/80 shadow-card transition-[border-color,box-shadow] duration-150 ease-snappy focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15">
				<textarea
					ref={ref}
					value={draft}
					rows={1}
					aria-label="Message"
					onChange={(event) => onDraft(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							if (!running) return;
							event.preventDefault();
							void stop();
							return;
						}
						if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
						event.preventDefault();
						submit();
					}}
					placeholder={placeholder}
					className="block max-h-[220px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-sm leading-6 text-fg outline-none placeholder:text-fg-subtle focus-visible:outline-none"
				/>
				<div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-2.5 pt-1 pb-2.5">
					{running ? (
						<div className="flex min-w-0 items-center gap-2">
							<Segmented ariaLabel="How the message is delivered" size="xs" options={MODES} value={mode} onChange={setMode} />
							<span className="hidden items-center gap-1.5 text-[11px] text-fg-subtle md:flex">
								<Kbd>Esc</Kbd> stops the run
							</span>
						</div>
					) : (
						<span className="hidden items-center gap-1.5 px-1 text-[11px] text-fg-subtle sm:flex">
							<Kbd>Enter</Kbd> send
							<span aria-hidden className="text-line-strong">
								·
							</span>
							<Kbd>Shift</Kbd>
							<Kbd>Enter</Kbd> new line
						</span>
					)}
					<div className="ml-auto flex min-w-0 items-center gap-1.5">
						{agents.length === 0 ? null : <AgentPicker />}
						{agent === undefined ? (
							<Select
								value={model ?? ""}
								onChange={(event) => setModel(event.target.value === "" ? undefined : event.target.value)}
								aria-label="Model"
								title="The model a run starts with"
								wrapperClassName="max-w-36 sm:max-w-48"
								className="bg-surface-1/70 text-fg-muted"
							>
								{modelIds.length === 0 ? <option value="">model</option> : null}
								{modelIds.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							</Select>
						) : null}
						<Select
							value={permissionMode ?? ""}
							onChange={(event) => setPermissionMode(event.target.value === "" ? undefined : event.target.value)}
							aria-label="Permission mode"
							title={permissionInfo?.title ?? "How much a run may do without asking"}
							wrapperClassName="max-w-32 sm:max-w-44"
							className="bg-surface-1/70 text-fg-muted"
						>
							{modes.length === 0 ? <option value="">permissions</option> : null}
							{modes.map((value) => (
								<option key={value} value={value} title={PERMISSION_MODE_INFO[value]?.title}>
									{PERMISSION_MODE_INFO[value]?.label ?? value}
								</option>
							))}
						</Select>
						{running ? (
							<IconButton
								label="Stop the run"
								tooltip="Stop the run (Esc)"
								icon={Square}
								variant="secondary"
								size="md"
								onClick={() => void stop()}
							/>
						) : null}
						<Button
							variant="primary"
							size="icon"
							onClick={submit}
							disabled={draft.trim() === ""}
							aria-label={sendLabel}
							title={running ? (mode === "steer" ? "Steer the run" : "Queue a follow-up") : "Send (Enter)"}
							icon={ArrowUp}
							className="disabled:border-line disabled:bg-surface-3 disabled:text-fg-disabled disabled:opacity-100"
						/>
					</div>
				</div>
			</div>
		</div>
	);
}
