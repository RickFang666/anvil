import { useEffect } from "react";
import { AddProjectDialog } from "./components/AddProjectDialog.tsx";
import { AppRail } from "./components/AppRail.tsx";
import { AutomationsView } from "./components/AutomationsView.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { Composer } from "./components/Composer.tsx";
import { GatewayView } from "./components/GatewayView.tsx";
import { PageHeader, ThreadMeta } from "./components/Header.tsx";
import { NeedsYou } from "./components/NeedsYou.tsx";
import { NewThreadDialog } from "./components/NewThreadDialog.tsx";
import { OnboardingView } from "./components/OnboardingView.tsx";
import { Panel } from "./components/Panel.tsx";
import { SettingsView } from "./components/SettingsView.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { ThreadTabs } from "./components/ThreadTabs.tsx";
import { Timeline, TodoStrip } from "./components/Timeline.tsx";
import { Banner, Button, Loading, Spinner } from "./components/ui.tsx";
import { useStore } from "./store.ts";

/** Whether a keystroke landed in something the person is typing into. Those fields handle Escape themselves. */
function isEditable(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (target.isContentEditable) return true;
	return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

export function App() {
	const bootstrap = useStore((state) => state.bootstrap);
	const notice = useStore((state) => state.notice);
	const dismissNotice = useStore((state) => state.dismissNotice);
	const reload = useStore((state) => state.reload);
	const todos = useStore((state) => state.conversation.todos);
	const gap = useStore((state) => state.conversation.gap);
	const sidebar = useStore((state) => state.sidebar);
	const panel = useStore((state) => state.panel);
	const page = useStore((state) => state.page);
	const reconnecting = useStore((state) => state.reconnecting);
	const toggleSidebar = useStore((state) => state.toggleSidebar);
	const togglePanel = useStore((state) => state.togglePanel);
	const onboarding = useStore((state) => state.onboarding);
	const onboardingDismissed = useStore((state) => state.onboardingDismissed);
	const server = useStore((state) => state.server);
	const loading = useStore((state) => state.loading);
	const demo = server?.demo === true;
	const demoDismissed = useStore((state) => state.demoDismissed);
	const dismissDemo = useStore((state) => state.dismissDemo);
	const draft = useStore((state) => state.draft);
	const setDraft = useStore((state) => state.setDraft);
	const blocked = useStore((state) => state.projectSwitchBlocked);
	const dismissBlocked = useStore((state) => state.dismissProjectSwitchBlocked);
	const openRunningTask = useStore((state) => state.openRunningTask);
	const stopRunningTask = useStore((state) => state.stopRunningTask);
	const newThreadOpen = useStore((state) => state.newThreadOpen);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const needsYouOpen = useStore((state) => state.needsYouOpen);
	const setNeedsYouOpen = useStore((state) => state.setNeedsYouOpen);

	const chat = page === "chat";
	const gateway = page === "gateway";
	const automations = page === "automations";
	const settings = page === "settings";
	// The panel belongs to a conversation: the gateway and automations pages use the whole column.
	const showPanel = chat && panel;
	// A workspace with no model connected opens on onboarding; a demo workspace never does.
	const showOnboarding = onboarding?.needsSetup === true && !onboardingDismissed && !demo;

	useEffect(() => {
		void bootstrap();
	}, [bootstrap]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			const state = useStore.getState();
			// A modal dialog or the palette owns the keyboard while it is open.
			const modalOpen = document.querySelector('[aria-modal="true"]') !== null;
			const tabsBlocked = modalOpen || state.paletteOpen;
			// Alt+1..9 jumps to the open tab at that position. Other Alt combos (AltGr included) are left alone.
			if (event.altKey && !event.ctrlKey && !event.metaKey) {
				if (!event.shiftKey && !event.isComposing) {
					const match = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
					const id = match === null ? undefined : state.openTabs[Number(match[1]) - 1];
					if (id !== undefined && !tabsBlocked) {
						event.preventDefault();
						state.setPage("chat");
						void state.openSession(id);
					}
				}
				return;
			}
			if ((event.ctrlKey || event.metaKey) && !event.altKey) {
				const key = event.key.toLowerCase();
				if (key === "k") {
					// The palette toggles from anywhere; it does not stack on top of another modal dialog.
					if (!state.paletteOpen && modalOpen) return;
					event.preventDefault();
					state.setPaletteOpen(!state.paletteOpen);
				} else if (key === "tab") {
					if (tabsBlocked) return;
					event.preventDefault();
					state.cycleTab(event.shiftKey ? -1 : 1);
				} else if (key === "w") {
					if (tabsBlocked || event.shiftKey) return;
					const active = state.conversation.sessionId;
					if (active === undefined || !state.openTabs.includes(active)) return;
					event.preventDefault();
					state.closeTab(active);
				} else if (key === "n") {
					event.preventDefault();
					state.setPaletteOpen(false);
					state.setPage("chat");
					state.setNewThreadOpen(true);
				} else if (key === "b") {
					event.preventDefault();
					state.toggleSidebar();
				} else if (key === "j") {
					// The panel belongs to the chat page: other pages use the whole column.
					if (state.page !== "chat") return;
					event.preventDefault();
					state.togglePanel();
				} else if (key === "i") {
					if (state.page !== "chat") return;
					const composer = document.querySelector<HTMLTextAreaElement>("[data-composer]");
					if (composer === null) return;
					event.preventDefault();
					composer.focus();
				} else if (key === ",") {
					if (modalOpen) return;
					event.preventDefault();
					state.setPage("settings");
				}
				return;
			}
			// Escape stops the run from anywhere that is not a field or a dialog; fields and dialogs handle their own.
			if (event.key !== "Escape" || event.isComposing) return;
			if (state.runId === undefined || state.paletteOpen) return;
			if (isEditable(event.target)) return;
			if (modalOpen) return;
			event.preventDefault();
			void state.stop();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	// The first paint waits for the server's answer, so onboarding never flashes the empty workspace.
	if (loading && server === undefined) {
		return (
			<div className="flex h-dvh items-center justify-center bg-surface-0 text-fg">
				<Loading label="Connecting to the workspace…" />
			</div>
		);
	}

	if (showOnboarding) return <OnboardingView />;

	return (
		<div className="flex h-dvh overflow-hidden bg-surface-0 text-fg">
			<AppRail />
			<Sidebar />
			{sidebar || showPanel ? (
				<button
					type="button"
					aria-label="Close the panels"
					onClick={() => {
						if (sidebar) toggleSidebar();
						else togglePanel();
					}}
					className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm lg:hidden"
				/>
			) : null}
			<main className="flex min-w-0 flex-1 flex-col">
				{chat ? <ThreadTabs /> : <PageHeader />}
				{chat && sessionId !== undefined ? <ThreadMeta /> : null}
				{blocked === undefined ? null : (
					<div className="shrink-0 px-3 pt-3 sm:px-4">
						<Banner
							tone="warn"
							className="mx-auto max-w-3xl"
							onDismiss={dismissBlocked}
							action={
								<div className="flex flex-wrap items-center gap-1.5">
									<Button variant="secondary" size="xs" onClick={openRunningTask} title="Open the running task">
										Open task
									</Button>
									<Button variant="secondary" size="xs" onClick={() => void stopRunningTask()} title="Stop the running task">
										Stop run
									</Button>
								</div>
							}
						>
							A task is still running — open it and stop it, or wait
						</Banner>
					</div>
				)}
				{notice === undefined ? null : (
					<div className="shrink-0 px-3 pt-3 sm:px-4">
						<Banner tone="danger" onDismiss={dismissNotice} className="mx-auto max-w-3xl">
							<span className="whitespace-pre-wrap break-words">{notice}</span>
						</Banner>
					</div>
				)}
				{reconnecting && chat ? (
					<div className="shrink-0 px-3 pt-3 sm:px-4">
						<Banner tone="warn" className="mx-auto max-w-3xl">
							<span className="flex items-center gap-2">
								<Spinner className="size-3.5" />
								Reconnecting to the run…
							</span>
						</Banner>
					</div>
				) : null}
				{gateway ? (
					<GatewayView />
				) : automations ? (
					<AutomationsView />
				) : settings ? (
					<SettingsView />
				) : (
					<>
						{demo && !demoDismissed ? (
							<div className="shrink-0 px-3 pt-2 sm:px-4">
								<Banner tone="info" className="mx-auto max-w-3xl" onDismiss={dismissDemo} dismissLabel="Dismiss demo notice">
									Demo workspace — scripted upstream, not a real model. Run{" "}
									<code className="rounded bg-black/30 px-1 py-px font-mono text-[11px] text-fg">
										anvil ui --cwd &lt;your project&gt;
									</code>{" "}
									for real work.
								</Banner>
							</div>
						) : null}
						{gap === undefined ? null : (
							<div className="shrink-0 px-4 pt-3 sm:px-6">
								<Banner
									tone="warn"
									className="mx-auto max-w-3xl"
									action={
										<Button variant="secondary" size="sm" onClick={() => void reload()}>
											Reload
										</Button>
									}
								>
									The server no longer holds frames {gap.from}–{gap.to} of this run.
								</Banner>
							</div>
						)}
						<Timeline onPick={setDraft} />
						<TodoStrip todos={todos} />
						<Composer draft={draft} onDraft={setDraft} />
					</>
				)}
			</main>
			{chat ? <Panel /> : null}
			<CommandPalette />
			<NeedsYou open={needsYouOpen} onClose={() => setNeedsYouOpen(false)} />
			<AddProjectDialog />
			{newThreadOpen ? <NewThreadDialog /> : null}
		</div>
	);
}
