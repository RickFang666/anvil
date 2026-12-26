import {
	useEffect,
	useId,
	useRef,
	type ButtonHTMLAttributes,
	type ComponentPropsWithRef,
	type HTMLAttributes,
	type InputHTMLAttributes,
	type KeyboardEvent,
	type ReactNode,
	type SelectHTMLAttributes,
	type TdHTMLAttributes,
	type TextareaHTMLAttributes,
	type ThHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import {
	ChevronDown,
	CircleAlert,
	CircleCheck,
	Info,
	LoaderCircle,
	TriangleAlert,
	X,
	type LucideIcon,
} from "lucide-react";

/** Joins class names, dropping the falsy ones. */
export function cn(...parts: Array<string | false | null | undefined>): string {
	return parts.filter(Boolean).join(" ");
}

/* ────────────────────────────── Button ────────────────────────────── */

export type ButtonVariant = "primary" | "secondary" | "ghost" | "subtle" | "danger" | "danger-ghost" | "active";
export type ButtonSize = "xs" | "sm" | "md" | "lg" | "icon-sm" | "icon";

const BUTTON_BASE =
	"inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-control border font-medium transition-[color,background-color,border-color,box-shadow,opacity] duration-150 ease-snappy outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-0 disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
	primary:
		"border-accent bg-accent text-accent-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.22),0_1px_2px_rgb(0_0_0/0.4)] hover:border-accent-hover hover:bg-accent-hover active:bg-accent",
	secondary:
		"border-line-strong/80 bg-surface-2 text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.04)] hover:border-line-strong hover:bg-surface-3 active:bg-surface-3",
	ghost: "border-transparent text-fg-muted hover:bg-surface-2 hover:text-fg active:bg-surface-3",
	subtle: "border-line bg-surface-1 text-fg-muted hover:border-line-strong hover:bg-surface-2 hover:text-fg",
	danger: "border-red-500/70 bg-red-600 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.12)] hover:border-red-400 hover:bg-[#c81e1e] active:bg-red-700",
	"danger-ghost": "border-transparent text-red-300 hover:bg-red-500/12 hover:text-red-200 active:bg-red-500/18",
	active: "border-accent/45 bg-accent/12 text-accent-fg hover:border-accent/60 hover:bg-accent/20",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
	xs: "h-6 gap-1 px-2 text-[11px] [&_svg]:size-3",
	sm: "h-7 px-2.5 text-xs [&_svg]:size-3.5",
	md: "h-8 px-3 text-[13px] [&_svg]:size-4",
	lg: "h-9 px-4 text-sm [&_svg]:size-4",
	"icon-sm": "size-7 p-0 [&_svg]:size-3.5",
	icon: "size-8 p-0 [&_svg]:size-4",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: ButtonVariant;
	size?: ButtonSize;
	/** Shows a spinner in place of the leading icon and disables the button. */
	loading?: boolean;
	icon?: LucideIcon;
	/** Marks the button as the dialog's initial focus target. */
	"data-autofocus"?: boolean | "";
}

export function Button({
	variant = "secondary",
	size = "sm",
	loading = false,
	icon: Icon,
	className,
	children,
	disabled,
	type = "button",
	...rest
}: ButtonProps) {
	return (
		<button
			type={type}
			disabled={disabled === true || loading}
			aria-busy={loading || undefined}
			className={cn(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], className)}
			{...rest}
		>
			{loading ? (
				<LoaderCircle className="animate-spin" aria-hidden />
			) : Icon === undefined ? null : (
				<Icon aria-hidden />
			)}
			{children}
		</button>
	);
}

export interface IconButtonProps extends Omit<ButtonProps, "children" | "icon" | "size"> {
	/** Accessible name; also the default tooltip. */
	label: string;
	icon: LucideIcon;
	/** Tooltip text when it should differ from the accessible name. */
	tooltip?: string;
	size?: "sm" | "md";
}

/** A square icon-only button. Always carries an aria-label and a native title tooltip. */
export function IconButton({
	label,
	icon: Icon,
	tooltip,
	size = "sm",
	variant = "ghost",
	className,
	loading = false,
	...rest
}: IconButtonProps) {
	return (
		<Button
			variant={variant}
			size={size === "sm" ? "icon-sm" : "icon"}
			aria-label={label}
			title={tooltip ?? label}
			icon={Icon}
			loading={loading}
			className={className}
			{...rest}
		/>
	);
}

/* ────────────────────────────── Segmented control ────────────────────────────── */

export interface SegmentedOption<T extends string> {
	id: T;
	label: string;
	icon?: LucideIcon;
	/** Tooltip; defaults to the label. */
	title?: string;
}

/** A two-or-more-way view switch. Uses aria-pressed buttons inside a labelled group. */
export function Segmented<T extends string>({
	options,
	value,
	onChange,
	ariaLabel,
	size = "sm",
	compactLabels = false,
	className,
}: {
	options: SegmentedOption<T>[];
	value: T;
	onChange: (value: T) => void;
	ariaLabel: string;
	size?: "xs" | "sm";
	/** Shows only the icons below the sm breakpoint; the label stays as the accessible name and tooltip. */
	compactLabels?: boolean;
	className?: string;
}) {
	return (
		<div
			role="group"
			aria-label={ariaLabel}
			className={cn("inline-flex shrink-0 items-center gap-0.5 rounded-control border border-line bg-surface-1 p-0.5", className)}
		>
			{options.map((option) => {
				const active = option.id === value;
				const Icon = option.icon;
				return (
					<button
						key={option.id}
						type="button"
						title={option.title ?? option.label}
						aria-label={compactLabels ? option.label : undefined}
						aria-pressed={active}
						onClick={() => onChange(option.id)}
						className={cn(
							"inline-flex items-center gap-1.5 rounded-[6px] font-medium transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
							size === "xs" ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-xs",
							compactLabels && "max-sm:px-2",
							active ? "bg-surface-3 text-fg shadow-card" : "text-fg-muted hover:text-fg",
						)}
					>
						{Icon === undefined ? null : (
							<Icon className={cn(size === "xs" ? "size-3" : "size-3.5", active ? "text-accent-fg" : "text-fg-subtle")} aria-hidden />
						)}
						{compactLabels ? <span className="hidden sm:inline">{option.label}</span> : option.label}
					</button>
				);
			})}
		</div>
	);
}

/* ────────────────────────────── Form primitives ────────────────────────────── */

const FIELD_BASE =
	"w-full min-w-0 rounded-control border border-line-strong/70 bg-surface-0 px-2.5 text-fg transition-[border-color,box-shadow,background-color] duration-150 ease-snappy outline-none placeholder:text-fg-subtle hover:border-line-strong focus-visible:border-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-red-500/60";

const FIELD_SIZES = {
	sm: "h-7 text-xs",
	md: "h-8 text-[13px]",
} as const;

export type FieldSize = keyof typeof FIELD_SIZES;

export interface InputProps extends Omit<ComponentPropsWithRef<"input">, "size"> {
	size?: FieldSize;
}

export function Input({ className, size = "sm", ...rest }: InputProps) {
	return <input className={cn(FIELD_BASE, FIELD_SIZES[size], className)} {...rest} />;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
	size?: FieldSize;
	/** Classes for the positioning wrapper (width constraints, flex behaviour). */
	wrapperClassName?: string;
}

export function Select({ className, size = "sm", wrapperClassName, children, ...rest }: SelectProps) {
	return (
		<span className={cn("relative inline-flex min-w-0 max-w-full", wrapperClassName)}>
			<select className={cn(FIELD_BASE, FIELD_SIZES[size], "cursor-pointer appearance-none pr-7", className)} {...rest}>
				{children}
			</select>
			<ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
		</span>
	);
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
	size?: FieldSize;
}

export function Textarea({ className, size = "sm", ...rest }: TextareaProps) {
	return <textarea className={cn(FIELD_BASE, "resize-y py-1.5 leading-relaxed", FIELD_SIZES[size], "h-auto", className)} {...rest} />;
}

/** Label + control + hint/error. Wrapping the control in the label makes the caption clickable. */
export function Field({
	label,
	hint,
	error,
	htmlFor,
	className,
	children,
}: {
	label: ReactNode;
	hint?: ReactNode;
	error?: string;
	htmlFor?: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<label htmlFor={htmlFor} className={cn("flex min-w-0 flex-col gap-1.5", className)}>
			<span className="text-xs font-medium text-fg-muted">{label}</span>
			{children}
			{error !== undefined ? (
				<span className="text-[11px] leading-snug text-red-300">{error}</span>
			) : hint === undefined ? null : (
				<span className="text-[11px] leading-snug text-fg-subtle">{hint}</span>
			)}
		</label>
	);
}

/* ────────────────────────────── Card / Badge / Stat ────────────────────────────── */

export function Card({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
	return (
		<div className={cn("min-w-0 rounded-card border border-line bg-surface-1/80 shadow-card", className)} {...rest}>
			{children}
		</div>
	);
}

export type BadgeTone = "neutral" | "accent" | "success" | "warn" | "danger" | "info" | "outline";

const BADGE_TONES: Record<BadgeTone, string> = {
	neutral: "border-line-strong/70 bg-surface-2 text-fg-muted",
	accent: "border-accent/35 bg-accent/10 text-accent-fg",
	success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
	warn: "border-amber-500/35 bg-amber-500/10 text-amber-200",
	danger: "border-red-500/35 bg-red-500/10 text-red-200",
	info: "border-sky-500/35 bg-sky-500/10 text-sky-200",
	outline: "border-line-strong bg-transparent text-fg-muted",
};

const BADGE_DOTS: Record<BadgeTone, string> = {
	neutral: "bg-zinc-500",
	accent: "bg-amber-400",
	success: "bg-emerald-400",
	warn: "bg-amber-400",
	danger: "bg-red-400",
	info: "bg-sky-400",
	outline: "bg-zinc-500",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
	tone?: BadgeTone;
	/** Shows a leading status dot in the tone's colour. */
	dot?: boolean;
	/** Makes the dot pulse (running states). */
	pulse?: boolean;
	size?: "xs" | "sm";
	icon?: LucideIcon;
}

export function Badge({ tone = "neutral", dot = false, pulse = false, size = "sm", icon: Icon, className, children, ...rest }: BadgeProps) {
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium whitespace-nowrap",
				size === "xs" ? "px-1.5 py-0.5 text-[10px] leading-none" : "px-2 py-0.5 text-[11px] leading-none",
				BADGE_TONES[tone],
				className,
			)}
			{...rest}
		>
			{dot ? <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", BADGE_DOTS[tone], pulse && "animate-pulse")} /> : null}
			{Icon === undefined ? null : <Icon className="size-3 shrink-0" aria-hidden />}
			{children}
		</span>
	);
}

/** A small monospace chip for model ids, protocols and other literal values. */
export function Chip({ className, children, ...rest }: HTMLAttributes<HTMLSpanElement>) {
	return (
		<span
			className={cn(
				"inline-flex max-w-full items-center truncate rounded-[5px] border border-line bg-surface-2/80 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-zinc-300",
				className,
			)}
			{...rest}
		>
			{children}
		</span>
	);
}

export function StatTile({
	label,
	value,
	hint,
	icon: Icon,
	tone = "default",
	className,
	title,
}: {
	label: string;
	value: ReactNode;
	hint?: ReactNode;
	icon?: LucideIcon;
	tone?: "default" | "accent" | "danger" | "success";
	className?: string;
	title?: string;
}) {
	return (
		<div
			title={title}
			className={cn(
				"min-w-0 rounded-card border px-3 py-2.5 shadow-card",
				tone === "accent"
					? "border-accent/30 bg-accent/[0.07]"
					: tone === "danger"
						? "border-red-500/25 bg-red-500/[0.06]"
						: tone === "success"
							? "border-emerald-500/25 bg-emerald-500/[0.06]"
							: "border-line bg-surface-1/80",
				className,
			)}
		>
			<p className="flex items-center gap-1.5 truncate text-[11px] font-medium text-fg-subtle">
				{Icon === undefined ? null : <Icon className="size-3.5 shrink-0" aria-hidden />}
				{label}
			</p>
			<p
				className={cn(
					"mt-1.5 font-mono text-lg leading-none font-medium tracking-tight tabular-nums",
					tone === "accent" ? "text-accent-fg" : tone === "danger" ? "text-red-200" : tone === "success" ? "text-emerald-200" : "text-fg",
				)}
			>
				{value}
			</p>
			{hint === undefined ? null : <p className="mt-1.5 truncate text-[11px] text-fg-subtle">{hint}</p>}
		</div>
	);
}

/* ────────────────────────────── Tabs ────────────────────────────── */

export interface TabItem<T extends string = string> {
	id: T;
	label: string;
	icon?: LucideIcon;
	/** Optional count or marker shown after the label. */
	badge?: ReactNode;
}

export interface TabsProps<T extends string> {
	tabs: TabItem<T>[];
	value: T;
	onChange: (value: T) => void;
	/** Shared prefix for the tab/panel ids: `${idPrefix}-tab-${id}` and `${idPrefix}-panel-${id}`. */
	idPrefix: string;
	ariaLabel: string;
	variant?: "underline" | "pill";
	className?: string;
}

/** Accessible tabs: role=tablist/tab, aria-selected, roving tabindex and arrow/Home/End keys. */
export function Tabs<T extends string>({
	tabs,
	value,
	onChange,
	idPrefix,
	ariaLabel,
	variant = "underline",
	className,
}: TabsProps<T>) {
	const refs = useRef<Array<HTMLButtonElement | null>>([]);
	const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		const last = tabs.length - 1;
		let next: number | undefined;
		if (event.key === "ArrowRight") next = index === last ? 0 : index + 1;
		else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = last;
		if (next === undefined) return;
		event.preventDefault();
		const target = tabs[next];
		if (target === undefined) return;
		onChange(target.id);
		refs.current[next]?.focus();
	};

	return (
		<div
			role="tablist"
			aria-label={ariaLabel}
			className={cn(
				variant === "underline"
					? "scrollbar-none flex items-center gap-1 overflow-x-auto"
					: "inline-flex max-w-full items-center gap-0.5 rounded-control border border-line bg-surface-1 p-0.5",
				className,
			)}
		>
			{tabs.map((tab, index) => {
				const active = tab.id === value;
				const Icon = tab.icon;
				return (
					<button
						key={tab.id}
						ref={(element) => {
							refs.current[index] = element;
						}}
						type="button"
						role="tab"
						id={`${idPrefix}-tab-${tab.id}`}
						aria-selected={active}
						aria-controls={`${idPrefix}-panel-${tab.id}`}
						tabIndex={active ? 0 : -1}
						onClick={() => onChange(tab.id)}
						onKeyDown={(event) => move(event, index)}
						className={cn(
							"group relative inline-flex shrink-0 items-center gap-1.5 font-medium whitespace-nowrap transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
							variant === "underline"
								? cn("rounded-control px-3 py-2.5 text-[13px]", active ? "text-fg" : "text-fg-muted hover:bg-surface-2/60 hover:text-fg")
								: cn("rounded-[6px] px-2.5 py-1.5 text-xs", active ? "bg-surface-3 text-fg shadow-card" : "text-fg-muted hover:text-fg"),
						)}
					>
						{Icon === undefined ? null : (
							<Icon
								className={cn(
									"size-4 shrink-0 transition-colors",
									active ? (variant === "underline" ? "text-accent" : "text-accent-fg") : "text-fg-subtle group-hover:text-fg-muted",
								)}
								aria-hidden
							/>
						)}
						{tab.label}
						{tab.badge === undefined ? null : (
							<span
								className={cn(
									"rounded-full px-1.5 py-px text-[10px] leading-4 tabular-nums",
									active ? "bg-accent/15 text-accent-fg" : "bg-surface-3 text-fg-subtle",
								)}
							>
								{tab.badge}
							</span>
						)}
						{variant === "underline" ? (
							<span
								aria-hidden
								className={cn(
									"absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-accent transition-opacity duration-150",
									active ? "opacity-100" : "opacity-0",
								)}
							/>
						) : null}
					</button>
				);
			})}
		</div>
	);
}

export function TabPanel({
	idPrefix,
	tab,
	className,
	children,
}: {
	idPrefix: string;
	tab: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<div
			role="tabpanel"
			id={`${idPrefix}-panel-${tab}`}
			aria-labelledby={`${idPrefix}-tab-${tab}`}
			tabIndex={0}
			className={cn("outline-none focus-visible:ring-2 focus-visible:ring-accent/40", className)}
		>
			{children}
		</div>
	);
}

/* ────────────────────────────── Feedback ────────────────────────────── */

export function Spinner({ className }: { className?: string }) {
	return <LoaderCircle aria-hidden className={cn("size-4 shrink-0 animate-spin text-fg-subtle", className)} />;
}

export function Loading({ label = "Loading…", className }: { label?: string; className?: string }) {
	return (
		<p role="status" aria-live="polite" className={cn("flex items-center justify-center gap-2 py-8 text-xs text-fg-subtle", className)}>
			<Spinner className="size-3.5" />
			{label}
		</p>
	);
}

export function EmptyState({
	icon: Icon,
	title,
	description,
	action,
	size = "md",
	className,
}: {
	icon?: LucideIcon;
	title: string;
	description?: ReactNode;
	action?: ReactNode;
	size?: "sm" | "md" | "lg";
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex flex-col items-center justify-center gap-3 px-4 text-center",
				size === "sm" ? "py-6" : size === "md" ? "py-10" : "py-14",
				className,
			)}
		>
			{Icon === undefined ? null : (
				<div className="flex size-10 items-center justify-center rounded-card border border-line bg-surface-2 text-fg-subtle shadow-card">
					<Icon className="size-5" aria-hidden />
				</div>
			)}
			<div className="max-w-sm">
				<p className={cn("font-medium text-fg", size === "lg" ? "text-base" : "text-sm")}>{title}</p>
				{description === undefined ? null : <p className="mt-1 text-xs leading-relaxed text-fg-subtle">{description}</p>}
			</div>
			{action}
		</div>
	);
}

/** An inline error message, optionally with a retry action. */
export function ErrorNote({
	children,
	onRetry,
	tone = "danger",
	className,
}: {
	children: ReactNode;
	onRetry?: () => void;
	tone?: "danger" | "warn";
	className?: string;
}) {
	return (
		<div
			role="alert"
			className={cn(
				"flex items-start gap-2 rounded-control border px-3 py-2 text-xs leading-relaxed",
				tone === "danger" ? "border-red-500/30 bg-red-500/10 text-red-200" : "border-amber-500/30 bg-amber-500/8 text-amber-200",
				className,
			)}
		>
			<CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
			<div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{children}</div>
			{onRetry === undefined ? null : (
				<Button
					size="xs"
					variant="ghost"
					onClick={onRetry}
					className="-my-0.5 shrink-0 text-current hover:bg-white/10 hover:text-current"
				>
					Retry
				</Button>
			)}
		</div>
	);
}

export type BannerTone = "info" | "warn" | "danger" | "success" | "accent";

const BANNER_TONES: Record<BannerTone, { box: string; icon: string; Icon: LucideIcon }> = {
	info: { box: "border-sky-500/30 bg-sky-500/8 text-sky-50", icon: "text-sky-300", Icon: Info },
	warn: { box: "border-amber-500/30 bg-amber-500/8 text-amber-50", icon: "text-amber-300", Icon: TriangleAlert },
	danger: { box: "border-red-500/35 bg-red-500/10 text-red-50", icon: "text-red-300", Icon: CircleAlert },
	success: { box: "border-emerald-500/30 bg-emerald-500/10 text-emerald-50", icon: "text-emerald-300", Icon: CircleCheck },
	accent: { box: "border-accent/30 bg-accent/8 text-amber-50", icon: "text-accent-fg", Icon: Info },
};

export function Banner({
	tone = "info",
	icon,
	title,
	children,
	action,
	onDismiss,
	dismissLabel = "Dismiss",
	className,
}: {
	tone?: BannerTone;
	icon?: LucideIcon;
	title?: ReactNode;
	children?: ReactNode;
	action?: ReactNode;
	onDismiss?: () => void;
	dismissLabel?: string;
	className?: string;
}) {
	const style = BANNER_TONES[tone];
	const Icon = icon ?? style.Icon;
	return (
		<div
			role={tone === "danger" ? "alert" : "status"}
			className={cn("flex items-start gap-2.5 rounded-card border px-3 py-2.5 text-xs leading-relaxed", style.box, className)}
		>
			<Icon className={cn("mt-0.5 size-4 shrink-0", style.icon)} aria-hidden />
			<div className="min-w-0 flex-1 break-words">
				{title === undefined ? null : <p className="font-medium">{title}</p>}
				{children === undefined ? null : <div className={cn(title !== undefined && "mt-0.5 text-[11px] opacity-85")}>{children}</div>}
			</div>
			{action === undefined ? null : <div className="shrink-0">{action}</div>}
			{onDismiss === undefined ? null : (
				<button
					type="button"
					onClick={onDismiss}
					aria-label={dismissLabel}
					title={dismissLabel}
					className="-mt-0.5 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-md opacity-70 transition hover:bg-white/10 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
				>
					<X className="size-3.5" aria-hidden />
				</button>
			)}
		</div>
	);
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
	return (
		<kbd
			className={cn(
				"inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-line-strong/80 bg-surface-2 px-1.5 font-sans text-[10px] font-medium text-fg-muted shadow-[inset_0_-1px_0_rgb(0_0_0/0.4)]",
				className,
			)}
		>
			{children}
		</kbd>
	);
}

/* ────────────────────────────── Table ────────────────────────────── */

/** A bordered table inside its own scroll area, so the header sticks while rows scroll. */
export function TableWrap({
	children,
	className,
	minWidth = 640,
	maxHeight = "28rem",
}: {
	children: ReactNode;
	className?: string;
	minWidth?: number;
	maxHeight?: string;
}) {
	return (
		<div
			className={cn("overflow-auto overscroll-contain rounded-card border border-line bg-surface-1/70 shadow-card", className)}
			style={{ maxHeight }}
		>
			<table className="w-full border-separate border-spacing-0 text-left text-xs" style={{ minWidth }}>
				{children}
			</table>
		</div>
	);
}

export function Th({
	children,
	align = "left",
	className,
	...rest
}: ThHTMLAttributes<HTMLTableCellElement> & { align?: "left" | "right" | "center" }) {
	return (
		<th
			scope="col"
			className={cn(
				"sticky top-0 z-10 border-b border-line bg-surface-2 px-3 py-2 text-[11px] font-medium tracking-wider whitespace-nowrap text-fg-subtle uppercase",
				align === "right" && "text-right",
				align === "center" && "text-center",
				className,
			)}
			{...rest}
		>
			{children}
		</th>
	);
}

export function Td({
	children,
	align = "left",
	mono = false,
	numeric = false,
	className,
	...rest
}: TdHTMLAttributes<HTMLTableCellElement> & {
	align?: "left" | "right" | "center";
	mono?: boolean;
	numeric?: boolean;
}) {
	return (
		<td
			className={cn(
				"border-b border-line/70 px-3 py-2 align-middle text-fg-muted",
				align === "right" && "text-right",
				align === "center" && "text-center",
				mono && "font-mono text-[11px]",
				numeric && "tabular-nums",
				className,
			)}
			{...rest}
		>
			{children}
		</td>
	);
}

export function Tr({ children, className, ...rest }: HTMLAttributes<HTMLTableRowElement>) {
	return (
		<tr className={cn("transition-colors duration-100 hover:bg-surface-2/70 [&:last-child>td]:border-b-0", className)} {...rest}>
			{children}
		</tr>
	);
}

/* ────────────────────────────── Modal / ConfirmDialog ────────────────────────────── */

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
		(element) => element.getClientRects().length > 0 && element.getAttribute("aria-hidden") !== "true",
	);
}

export interface ModalProps {
	open: boolean;
	onClose: () => void;
	title: ReactNode;
	description?: ReactNode;
	children?: ReactNode;
	footer?: ReactNode;
	size?: "sm" | "md" | "lg" | "xl";
	/** While busy, Escape and the backdrop do not close the dialog. */
	busy?: boolean;
	className?: string;
}

const MODAL_SIZES: Record<NonNullable<ModalProps["size"]>, string> = {
	sm: "sm:max-w-md",
	md: "sm:max-w-lg",
	lg: "sm:max-w-2xl",
	xl: "sm:max-w-3xl",
};

/**
 * An accessible dialog: aria-modal, Escape to close, focus trapped inside, initial focus on the first
 * [data-autofocus] element (or the first focusable one), and focus returned to the opener on close.
 * On phones it docks to the bottom edge as a sheet.
 */
export function Modal({ open, onClose, title, description, children, footer, size = "md", busy = false, className }: ModalProps) {
	const dialogRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const titleId = useId();
	const descriptionId = useId();
	const busyRef = useRef(busy);
	const closeRef = useRef(onClose);
	busyRef.current = busy;
	closeRef.current = onClose;

	useEffect(() => {
		if (!open) return;
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const previousOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		const dialog = dialogRef.current;
		const frame = requestAnimationFrame(() => {
			if (dialog === null) return;
			// Prefer an explicit target, then the first field of the body (not the header close button).
			const body = bodyRef.current;
			const target =
				dialog.querySelector<HTMLElement>("[data-autofocus]") ??
				(body === null ? undefined : focusableIn(body)[0]) ??
				focusableIn(dialog)[0] ??
				dialog;
			target.focus({ preventScroll: true });
		});
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				if (!busyRef.current) closeRef.current();
				return;
			}
			if (event.key !== "Tab") return;
			const root = dialogRef.current;
			if (root === null) return;
			const items = focusableIn(root);
			if (items.length === 0) {
				event.preventDefault();
				root.focus();
				return;
			}
			const first = items[0];
			const last = items[items.length - 1];
			if (first === undefined || last === undefined) return;
			const active = document.activeElement;
			if (event.shiftKey && (active === first || active === root)) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && active === last) {
				event.preventDefault();
				first.focus();
			} else if (active === null || !root.contains(active)) {
				event.preventDefault();
				first.focus();
			}
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("keydown", onKeyDown, true);
			document.body.style.overflow = previousOverflow;
			opener?.focus?.({ preventScroll: true });
		};
	}, [open]);

	if (!open) return null;

	return createPortal(
		<div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
			<div
				aria-hidden
				className="animate-fade-in absolute inset-0 bg-black/65 backdrop-blur-[2px]"
				onClick={() => {
					if (!busy) onClose();
				}}
			/>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				aria-describedby={description === undefined ? undefined : descriptionId}
				tabIndex={-1}
				className={cn(
					"relative flex max-h-[92dvh] w-full animate-slide-up flex-col overflow-hidden rounded-t-dialog border border-line-strong bg-surface-1 shadow-dialog outline-none sm:max-h-[86dvh] sm:animate-pop-in sm:rounded-dialog",
					MODAL_SIZES[size],
					className,
				)}
			>
				<header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
					<div className="min-w-0 flex-1">
						<h2 id={titleId} className="text-sm font-semibold tracking-tight text-fg">
							{title}
						</h2>
						{description === undefined ? null : (
							<p id={descriptionId} className="mt-1 text-xs leading-relaxed text-fg-muted">
								{description}
							</p>
						)}
					</div>
					<IconButton
						label="Close dialog"
						tooltip="Close (Esc)"
						icon={X}
						size="sm"
						onClick={onClose}
						disabled={busy}
						className="-mt-1 -mr-1.5"
					/>
				</header>
				{children === undefined ? null : (
					<div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
						{children}
					</div>
				)}
				{footer === undefined ? null : (
					<footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-1 px-5 py-3">
						{footer}
					</footer>
				)}
			</div>
		</div>,
		document.body,
	);
}

export function ConfirmDialog({
	open,
	title,
	description,
	confirmLabel = "Confirm",
	cancelLabel = "Cancel",
	tone = "danger",
	busy = false,
	onConfirm,
	onCancel,
	children,
}: {
	open: boolean;
	title: ReactNode;
	description?: ReactNode;
	confirmLabel?: string;
	cancelLabel?: string;
	tone?: "danger" | "primary";
	busy?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
	children?: ReactNode;
}) {
	return (
		<Modal
			open={open}
			onClose={onCancel}
			title={title}
			description={description}
			size="sm"
			busy={busy}
			footer={
				<>
					<Button variant="secondary" size="md" onClick={onCancel} disabled={busy} data-autofocus={tone === "danger" ? "" : undefined}>
						{cancelLabel}
					</Button>
					<Button
						variant={tone === "danger" ? "danger" : "primary"}
						size="md"
						loading={busy}
						onClick={onConfirm}
						data-autofocus={tone === "danger" ? undefined : ""}
					>
						{busy ? "Working…" : confirmLabel}
					</Button>
				</>
			}
		>
			{children}
		</Modal>
	);
}
