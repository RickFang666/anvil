import type { ReactNode } from "react";
import {
	ActivityIndicator,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
	type StyleProp,
	type TextInputProps,
	type TextStyle,
	type ViewStyle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { theme } from "../theme.ts";

/** A screen's frame: the zinc background, safe from the notch and the status bar. */
export function Screen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
	return (
		<SafeAreaView edges={["top", "left", "right"]} style={[styles.screen, style]}>
			{children}
		</SafeAreaView>
	);
}

/** The bar every screen carries: a back action on the left, a title and subtitle, and actions on the right. */
export function TopBar(props: { title: string; subtitle?: string; onBack?: () => void; backLabel?: string; right?: ReactNode }) {
	return (
		<View style={styles.topBar}>
			{props.onBack === undefined ? null : (
				<Pressable
					onPress={props.onBack}
					hitSlop={10}
					style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
					accessibilityRole="button"
					accessibilityLabel={props.backLabel ?? "Back"}
				>
					<Text style={styles.backText}>‹ {props.backLabel ?? "Back"}</Text>
				</Pressable>
			)}
			<View style={styles.topBarText}>
				<Text style={styles.topBarTitle} numberOfLines={1}>
					{props.title}
				</Text>
				{props.subtitle === undefined || props.subtitle === "" ? null : (
					<Text style={styles.topBarSubtitle} numberOfLines={1} ellipsizeMode="middle">
						{props.subtitle}
					</Text>
				)}
			</View>
			{props.right === undefined ? null : <View style={styles.topBarRight}>{props.right}</View>}
		</View>
	);
}

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "sky";

const BUTTON_VARIANTS: Record<ButtonVariant, { box: ViewStyle; text: TextStyle }> = {
	primary: { box: { backgroundColor: theme.accent, borderColor: theme.accent }, text: { color: theme.accentText, fontWeight: "700" } },
	secondary: { box: { backgroundColor: theme.surface, borderColor: theme.borderStrong }, text: { color: theme.textSoft, fontWeight: "600" } },
	ghost: { box: { backgroundColor: "transparent", borderColor: "transparent" }, text: { color: theme.textMuted, fontWeight: "600" } },
	danger: { box: { backgroundColor: theme.dangerSoft, borderColor: theme.dangerBorder }, text: { color: theme.dangerText, fontWeight: "600" } },
	sky: { box: { backgroundColor: theme.skySoft, borderColor: theme.skyBorder }, text: { color: theme.skyText, fontWeight: "600" } },
};

export function Button(props: {
	label: string;
	onPress: () => void;
	variant?: ButtonVariant;
	disabled?: boolean;
	busy?: boolean;
	small?: boolean;
	style?: StyleProp<ViewStyle>;
	accessibilityLabel?: string;
}) {
	const variant = BUTTON_VARIANTS[props.variant ?? "secondary"];
	const disabled = props.disabled === true || props.busy === true;
	return (
		<Pressable
			onPress={props.onPress}
			disabled={disabled}
			accessibilityRole="button"
			accessibilityLabel={props.accessibilityLabel ?? props.label}
			accessibilityState={{ disabled }}
			style={({ pressed }) => [
				styles.button,
				props.small === true && styles.buttonSmall,
				variant.box,
				pressed && !disabled && styles.buttonPressed,
				disabled && styles.buttonDisabled,
				props.style,
			]}
		>
			{props.busy === true ? <ActivityIndicator size="small" color={variant.text.color} style={styles.buttonSpinner} /> : null}
			<Text style={[styles.buttonText, props.small === true && styles.buttonTextSmall, variant.text]} numberOfLines={1}>
				{props.label}
			</Text>
		</Pressable>
	);
}

export function Field(props: TextInputProps & { label: string; hint?: string }) {
	const { label, hint, style, ...input } = props;
	return (
		<View style={styles.field}>
			<Text style={styles.fieldLabel}>{label}</Text>
			<TextInput {...input} placeholderTextColor={theme.textFaint} selectionColor={theme.accent} style={[styles.input, style]} />
			{hint === undefined ? null : <Text style={styles.fieldHint}>{hint}</Text>}
		</View>
	);
}

export type BannerTone = "info" | "warn" | "error" | "success";

const BANNER_TONES: Record<BannerTone, { box: ViewStyle; body: TextStyle; title: TextStyle }> = {
	info: { box: { backgroundColor: theme.surfaceMuted, borderColor: theme.border }, body: { color: theme.textMuted }, title: { color: theme.textSoft } },
	warn: { box: { backgroundColor: theme.amberSoft, borderColor: theme.amberBorder }, body: { color: theme.amberText }, title: { color: theme.amberText } },
	error: { box: { backgroundColor: theme.dangerSoft, borderColor: theme.dangerBorder }, body: { color: theme.dangerText }, title: { color: theme.dangerText } },
	success: { box: { backgroundColor: theme.successSoft, borderColor: theme.successBorder }, body: { color: theme.success }, title: { color: theme.success } },
};

export function Banner(props: { tone?: BannerTone; title?: string; text: string; onDismiss?: () => void; style?: StyleProp<ViewStyle> }) {
	const tone = BANNER_TONES[props.tone ?? "info"];
	return (
		<View style={[styles.banner, tone.box, props.style]}>
			<View style={styles.bannerText}>
				{props.title === undefined ? null : <Text style={[styles.bannerTitle, tone.title]}>{props.title}</Text>}
				<Text style={[styles.bannerBody, tone.body]} selectable>
					{props.text}
				</Text>
			</View>
			{props.onDismiss === undefined ? null : (
				<Pressable onPress={props.onDismiss} hitSlop={10} accessibilityRole="button" accessibilityLabel="Dismiss">
					<Text style={[styles.bannerDismiss, tone.body]}>✕</Text>
				</Pressable>
			)}
		</View>
	);
}

export type PillTone = "neutral" | "amber" | "success" | "danger" | "sky";

const PILL_TONES: Record<PillTone, { box: ViewStyle; text: TextStyle }> = {
	neutral: { box: { backgroundColor: theme.surface, borderColor: theme.border }, text: { color: theme.textMuted } },
	amber: { box: { backgroundColor: theme.amberSoft, borderColor: theme.amberBorder }, text: { color: theme.amberText } },
	success: { box: { backgroundColor: theme.successSoft, borderColor: theme.successBorder }, text: { color: theme.success } },
	danger: { box: { backgroundColor: theme.dangerSoft, borderColor: theme.dangerBorder }, text: { color: theme.dangerText } },
	sky: { box: { backgroundColor: theme.skySoft, borderColor: theme.skyBorder }, text: { color: theme.skyText } },
};

export function Pill({ label, tone = "neutral" }: { label: string; tone?: PillTone }) {
	const style = PILL_TONES[tone];
	return (
		<View style={[styles.pill, style.box]}>
			<Text style={[styles.pillText, style.text]} numberOfLines={1}>
				{label}
			</Text>
		</View>
	);
}

export function SectionLabel({ children }: { children: string }) {
	return <Text style={styles.sectionLabel}>{children}</Text>;
}

export function EmptyState({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
	return (
		<View style={styles.empty}>
			<Text style={styles.emptyTitle}>{title}</Text>
			{text === undefined ? null : <Text style={styles.emptyText}>{text}</Text>}
			{children}
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: theme.bg },
	topBar: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: 14,
		paddingVertical: 10,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: theme.border,
		minHeight: 52,
	},
	backButton: { paddingVertical: 4, paddingRight: 2 },
	backText: { color: theme.textMuted, fontSize: 14, fontWeight: "600" },
	pressed: { opacity: 0.6 },
	topBarText: { flex: 1, minWidth: 0 },
	topBarTitle: { color: theme.text, fontSize: 16, fontWeight: "700" },
	topBarSubtitle: { color: theme.textDim, fontSize: 11.5, marginTop: 1 },
	topBarRight: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },

	button: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		borderRadius: 10,
		borderWidth: StyleSheet.hairlineWidth,
		paddingHorizontal: 14,
		paddingVertical: 10,
		minHeight: 42,
	},
	buttonSmall: { paddingHorizontal: 10, paddingVertical: 6, minHeight: 32, borderRadius: 8 },
	buttonPressed: { opacity: 0.8 },
	buttonDisabled: { opacity: 0.45 },
	buttonSpinner: { marginRight: 6 },
	buttonText: { fontSize: 14 },
	buttonTextSmall: { fontSize: 12.5 },

	field: { gap: 6 },
	fieldLabel: { color: theme.textDim, fontSize: 11, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase" },
	input: {
		backgroundColor: theme.surface,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 12,
		paddingHorizontal: 14,
		paddingVertical: 12,
		color: theme.text,
		fontSize: 15,
	},
	fieldHint: { color: theme.textDim, fontSize: 12, lineHeight: 17 },

	banner: {
		flexDirection: "row",
		alignItems: "flex-start",
		gap: 10,
		borderRadius: 10,
		borderWidth: StyleSheet.hairlineWidth,
		paddingHorizontal: 12,
		paddingVertical: 9,
	},
	bannerText: { flex: 1, minWidth: 0, gap: 2 },
	bannerTitle: { fontSize: 12.5, fontWeight: "700" },
	bannerBody: { fontSize: 12.5, lineHeight: 18 },
	bannerDismiss: { fontSize: 13, fontWeight: "700", paddingHorizontal: 2 },

	pill: {
		borderRadius: 999,
		borderWidth: StyleSheet.hairlineWidth,
		paddingHorizontal: 8,
		paddingVertical: 3,
		maxWidth: 160,
	},
	pillText: { fontSize: 11, fontWeight: "600" },

	sectionLabel: { color: theme.textDim, fontSize: 11, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase", paddingHorizontal: 4 },

	empty: { alignItems: "center", paddingHorizontal: 24, paddingVertical: 36, gap: 8 },
	emptyTitle: { color: theme.textSoft, fontSize: 17, fontWeight: "600", textAlign: "center" },
	emptyText: { color: theme.textDim, fontSize: 13, lineHeight: 19, textAlign: "center" },
});
