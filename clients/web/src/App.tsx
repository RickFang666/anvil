import { useEffect, useState } from "react";
import { Composer } from "./components/Composer.tsx";
import { GatewayView } from "./components/GatewayView.tsx";
import { Header } from "./components/Header.tsx";
import { OnboardingView } from "./components/OnboardingView.tsx";
import { Panel } from "./components/Panel.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Timeline, TodoStrip } from "./components/Timeline.tsx";
import { Banner, Button, Loading, Spinner } from "./components/ui.tsx";
import { useStore } from "./store.ts";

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
	const [draft, setDraft] = useState("");

	const gateway = page === "gateway";
	// The panel belongs to a conversation: the gateway view uses the whole column.
	const showPanel = !gateway && panel;
	// A workspace with no model connected opens on onboarding; a demo workspace never does.
	const showOnboarding = onboarding?.needsSetup === true && !onboardingDismissed && !demo;

	useEffect(() => {
		void bootstrap();
	}, [bootstrap]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
			const key = event.key.toLowerCase();
			if (key === "b") {
				event.preventDefault();
				toggleSidebar();
			} else if (key === "j") {
				// The panel belongs to the chat page: the gateway console uses the whole column.
				if (page !== "chat") return;
				event.preventDefault();
				togglePanel();
			} else if (key === "i") {
				if (page !== "chat") return;
				const composer = document.querySelector<HTMLTextAreaElement>("[data-composer]");
				if (composer === null) return;
				event.preventDefault();
				composer.focus();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [toggleSidebar, togglePanel, page]);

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
				<Header />
				{notice === undefined ? null : (
					<div className="shrink-0 px-3 pt-3 sm:px-4">
						<Banner tone="danger" onDismiss={dismissNotice} className="mx-auto max-w-3xl">
							<span className="whitespace-pre-wrap break-words">{notice}</span>
						</Banner>
					</div>
				)}
				{reconnecting && !gateway ? (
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
			{gateway ? null : <Panel />}
		</div>
	);
}
