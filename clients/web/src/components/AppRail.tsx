import type { ReactNode } from "react";
import { Bell, Clock, MessageSquare, Network, Settings, type LucideIcon } from "lucide-react";
import { actionableNeedsYou, useStore, type Page } from "../store.ts";
import { LogoMark } from "./Logo.tsx";
import { cn } from "./ui.tsx";

const ITEM =
	"relative flex size-9 items-center justify-center rounded-control transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

function itemClass(active: boolean): string {
	return cn(
		ITEM,
		active
			? "bg-surface-3 text-fg shadow-card ring-1 ring-accent/25"
			: "text-fg-subtle hover:bg-surface-2 hover:text-fg",
	);
}

function RailButton({
	label,
	tooltip,
	icon: Icon,
	active,
	current,
	onClick,
	children,
}: {
	label: string;
	tooltip: string;
	icon: LucideIcon;
	active?: boolean;
	current?: "page";
	onClick: () => void;
	children?: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-label={label}
			aria-current={current}
			title={tooltip}
			onClick={onClick}
			className={itemClass(active === true)}
		>
			<Icon className={cn("size-4", active === true && "text-accent-fg")} aria-hidden />
			{children}
		</button>
	);
}

/**
 * The icon rail on the far left: the app's primary destinations — threads, the Needs you inbox,
 * automations, the gateway console and settings. It stays put while the sidebar and the workspace
 * change, so every destination is one click away from anywhere.
 */
export function AppRail() {
	const page = useStore((state) => state.page);
	const setPage = useStore((state) => state.setPage);
	const needsYou = useStore((state) => state.needsYou);
	const needsYouDismissed = useStore((state) => state.needsYouDismissed);
	const setNeedsYouOpen = useStore((state) => state.setNeedsYouOpen);
	const gatewayRunning = useStore((state) => state.gatewayRunning);
	const waiting = actionableNeedsYou(needsYou, needsYouDismissed).length;

	const go = (next: Page) => () => setPage(next);

	return (
		<nav
			aria-label="Primary"
			className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line bg-surface-1 py-2"
		>
			<span
				title="Anvil"
				className="mb-1.5 flex size-8 items-center justify-center rounded-[9px] border border-accent/30 bg-accent/12"
			>
				<LogoMark size={20} />
			</span>

			<RailButton
				label="Threads"
				tooltip="Threads"
				icon={MessageSquare}
				active={page === "chat"}
				current={page === "chat" ? "page" : undefined}
				onClick={go("chat")}
			/>
			<RailButton
				label={waiting > 0 ? `Needs you (${waiting})` : "Needs you"}
				tooltip="Needs you — approvals, questions and finished runs"
				icon={Bell}
				onClick={() => setNeedsYouOpen(true)}
			>
				{waiting > 0 ? (
					<span
						aria-hidden
						className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[9px] leading-none font-semibold text-zinc-950 tabular-nums"
					>
						{waiting}
					</span>
				) : null}
			</RailButton>
			<RailButton
				label="Automations"
				tooltip="Automations — scheduled runs"
				icon={Clock}
				active={page === "automations"}
				current={page === "automations" ? "page" : undefined}
				onClick={go("automations")}
			/>
			<RailButton
				label="Gateway"
				tooltip={`Model gateway — ${gatewayRunning === true ? "running" : gatewayRunning === false ? "offline" : "checking"}`}
				icon={Network}
				active={page === "gateway"}
				current={page === "gateway" ? "page" : undefined}
				onClick={go("gateway")}
			>
				<span
					aria-hidden
					className={cn(
						"absolute right-1 bottom-1 size-1.5 rounded-full",
						gatewayRunning === true ? "bg-emerald-400" : gatewayRunning === false ? "bg-zinc-500" : "bg-zinc-600",
					)}
				/>
			</RailButton>

			<span className="flex-1" />

			<RailButton
				label="Settings"
				tooltip="Settings (Ctrl+,)"
				icon={Settings}
				active={page === "settings"}
				current={page === "settings" ? "page" : undefined}
				onClick={go("settings")}
			/>
		</nav>
	);
}
