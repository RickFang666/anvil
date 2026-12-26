import { memo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextStyle, type ViewStyle } from "react-native";
import {
	describeToolCall,
	toolResultPatch,
	toolResultText,
	type ApprovalRow,
	type AskRow,
	type AssistantRow,
	type ConversationRow,
	type NoticeRow,
	type ToolRow,
	type UserRow,
} from "@anvil-agent/client-api";
import { clip, formatDuration, pretty } from "../format.ts";
import { useStore } from "../store.ts";
import { theme } from "../theme.ts";
import { Button } from "./ui.tsx";

/** A monospace block a long output scrolls inside, instead of stretching the whole feed. */
function MonoBlock({ text, maxHeight = 240 }: { text: string; maxHeight?: number }) {
	return (
		<ScrollView style={[styles.monoBox, { maxHeight }]} nestedScrollEnabled>
			<Text style={styles.monoText} selectable>
				{text}
			</Text>
		</ScrollView>
	);
}

const UserRowView = memo(function UserRowView({ row }: { row: UserRow }) {
	return (
		<View style={styles.userWrap}>
			<View style={styles.userBubble}>
				<Text style={styles.userText} selectable>
					{row.text}
				</Text>
				{row.images > 0 ? (
					<Text style={styles.userMeta}>
						{row.images} {row.images === 1 ? "image" : "images"}
					</Text>
				) : null}
				{row.queued === undefined ? null : (
					<Text style={styles.userQueued}>
						{row.queued === "steer" ? "sent while the run worked · steering it" : "queued until the turn ends"}
					</Text>
				)}
			</View>
		</View>
	);
});

const AssistantRowView = memo(function AssistantRowView({ row }: { row: AssistantRow }) {
	const [thinkingOpen, setThinkingOpen] = useState(false);
	return (
		<View style={styles.assistant}>
			{row.thinking === "" ? null : (
				<View style={styles.thinkingWrap}>
					<Pressable
						onPress={() => setThinkingOpen((value) => !value)}
						hitSlop={6}
						style={styles.thinkingToggle}
						accessibilityRole="button"
						accessibilityState={{ expanded: thinkingOpen }}
					>
						<Text style={styles.thinkingLabel}>{thinkingOpen ? "▾" : "▸"} Reasoning</Text>
					</Pressable>
					{thinkingOpen ? <MonoBlock text={clip(row.thinking, 6000)} maxHeight={220} /> : null}
				</View>
			)}
			{row.text === "" && row.streaming ? <Text style={styles.streamingHint}>Thinking…</Text> : null}
			{row.text === "" ? null : (
				<Text style={styles.assistantText} selectable>
					{row.text}
					{row.streaming ? <Text style={styles.cursor}>▍</Text> : null}
				</Text>
			)}
		</View>
	);
});

const TOOL_MARKS: Record<ToolRow["status"], { mark: string; color: string }> = {
	running: { mark: "◌", color: theme.accentBright },
	done: { mark: "✓", color: theme.success },
	error: { mark: "✕", color: theme.danger },
	abandoned: { mark: "–", color: theme.textDim },
};

const ToolRowView = memo(function ToolRowView({ row }: { row: ToolRow }) {
	const [open, setOpen] = useState(false);
	const summary = describeToolCall(row.toolName, row.args, row.result);
	const text = row.result === undefined ? "" : toolResultText(row.result);
	const patch = row.result === undefined ? undefined : toolResultPatch(row.result);
	const mark = TOOL_MARKS[row.status];
	return (
		<View style={styles.toolCard}>
			<Pressable
				onPress={() => setOpen((value) => !value)}
				style={({ pressed }) => [styles.toolHeader, pressed && styles.pressed]}
				accessibilityRole="button"
				accessibilityState={{ expanded: open }}
				accessibilityLabel={`${summary.label} ${summary.detail}, ${row.status}`}
			>
				<Text style={[styles.toolMark, { color: mark.color }]}>{mark.mark}</Text>
				<Text style={styles.toolLabel}>{summary.label}</Text>
				<Text style={styles.toolDetail} numberOfLines={1}>
					{summary.detail}
				</Text>
				{row.durationMs === undefined ? null : <Text style={styles.toolDuration}>{formatDuration(row.durationMs)}</Text>}
				<Text style={styles.chevron}>{open ? "▾" : "▸"}</Text>
			</Pressable>
			{open ? (
				<View style={styles.toolBody}>
					{row.args === undefined ? null : (
						<View>
							<Text style={styles.blockLabel}>Arguments</Text>
							<MonoBlock text={pretty(row.args, 2000)} maxHeight={180} />
						</View>
					)}
					{patch === undefined ? null : (
						<View>
							<Text style={styles.blockLabel}>Changes</Text>
							<MonoBlock text={clip(patch, 6000)} maxHeight={260} />
						</View>
					)}
					{text === "" ? null : (
						<View>
							<Text style={styles.blockLabel}>{row.status === "error" ? "Error" : "Result"}</Text>
							<MonoBlock text={clip(text, 6000)} maxHeight={260} />
						</View>
					)}
					{row.status === "abandoned" ? (
						<Text style={styles.abandoned}>The session ended before this call returned a result.</Text>
					) : null}
				</View>
			) : null}
		</View>
	);
});

const ApprovalView = memo(function ApprovalView({ row }: { row: ApprovalRow }) {
	const answer = useStore((state) => state.answerApproval);
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const { approval, resolution } = row;
	const decide = (decision: "allow" | "deny", scope: "once" | "session"): void => {
		if (busy) return;
		setBusy(true);
		void answer(approval.id, decision, scope, comment).finally(() => setBusy(false));
	};
	return (
		<View style={[styles.card, resolution === undefined ? styles.approvalPending : styles.cardQuiet]}>
			<View style={styles.cardHeader}>
				<Text style={[styles.cardKind, { color: theme.accentBright }]}>Approval</Text>
				<Text style={styles.cardTitle} numberOfLines={1}>
					{approval.tool}
				</Text>
				{approval.effect === undefined ? null : (
					<View style={styles.tag}>
						<Text style={styles.tagText}>{approval.effect}</Text>
					</View>
				)}
				{approval.mode === undefined ? null : <Text style={styles.cardNote}>{approval.mode}</Text>}
			</View>
			{approval.params === undefined ? null : <MonoBlock text={pretty(approval.params, 1500)} maxHeight={160} />}
			{resolution === undefined ? (
				<View style={styles.approvalActions}>
					<TextInput
						value={comment}
						onChangeText={setComment}
						placeholder="a note for the run (optional)"
						placeholderTextColor={theme.textFaint}
						selectionColor={theme.accent}
						style={styles.noteInput}
						editable={!busy}
					/>
					<View style={styles.buttonRow}>
						<Button label="Allow once" variant="primary" small busy={busy} onPress={() => decide("allow", "once")} />
						<Button label="Allow session" variant="secondary" small disabled={busy} onPress={() => decide("allow", "session")} />
						<Button label="Deny" variant="danger" small disabled={busy} onPress={() => decide("deny", "once")} />
					</View>
				</View>
			) : (
				<Text style={styles.resolution}>
					{resolution.decision === "allow" ? "Allowed" : "Denied"}
					{resolution.scope === "session" ? " for the session" : ""}
					{resolution.auto === true ? " · the session already allowed it" : ""}
					{resolution.comment === undefined ? "" : ` · ${resolution.comment}`}
				</Text>
			)}
		</View>
	);
});

const AskView = memo(function AskView({ row }: { row: AskRow }) {
	const answer = useStore((state) => state.answerAsk);
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const { ask, settled } = row;
	const choices = ask.choices ?? [];
	const send = (value: string | undefined): void => {
		if (busy) return;
		setBusy(true);
		void answer(ask.id, value).finally(() => setBusy(false));
	};
	return (
		<View style={[styles.card, settled ? styles.cardQuiet : styles.askPending]}>
			<Text style={[styles.cardKind, { color: theme.sky }]}>Question</Text>
			<Text style={styles.askQuestion} selectable>
				{ask.question}
			</Text>
			{settled ? (
				<Text style={styles.resolution}>
					{row.answer === undefined ? "Nobody answered; the run decided for itself." : `Answered: ${row.answer}`}
				</Text>
			) : (
				<>
					{choices.length === 0 ? null : (
						<View style={styles.choiceChips}>
							{choices.map((choice) => (
								<Pressable
									key={choice}
									onPress={() => send(choice)}
									disabled={busy}
									style={({ pressed }) => [styles.choiceChip, pressed && styles.pressed]}
									accessibilityRole="button"
								>
									<Text style={styles.choiceChipText}>{choice}</Text>
								</Pressable>
							))}
						</View>
					)}
					<View style={styles.askRow}>
						<TextInput
							value={text}
							onChangeText={setText}
							placeholder="or write an answer"
							placeholderTextColor={theme.textFaint}
							selectionColor={theme.sky}
							style={styles.noteInput}
							editable={!busy}
							onSubmitEditing={() => send(text)}
							returnKeyType="send"
						/>
						<Button label="Answer" variant="sky" small disabled={busy} onPress={() => send(text)} />
						<Button label="Skip" variant="ghost" small disabled={busy} onPress={() => send(undefined)} />
					</View>
				</>
			)}
		</View>
	);
});

const NOTICE_TONES: Record<NoticeRow["tone"], { box: ViewStyle; text: TextStyle }> = {
	info: { box: { backgroundColor: theme.surfaceMuted, borderColor: theme.border }, text: { color: theme.textMuted } },
	warn: { box: { backgroundColor: theme.amberSoft, borderColor: theme.amberBorder }, text: { color: theme.amberText } },
	error: { box: { backgroundColor: theme.dangerSoft, borderColor: theme.dangerBorder }, text: { color: theme.dangerText } },
};

const NoticeView = memo(function NoticeView({ row }: { row: NoticeRow }) {
	const tone = NOTICE_TONES[row.tone];
	return (
		<View style={[styles.notice, tone.box]}>
			<Text style={[styles.noticeTitle, tone.text]}>{row.title}</Text>
			{row.text === "" ? null : (
				<Text style={[styles.noticeText, tone.text]} selectable>
					{row.text}
				</Text>
			)}
		</View>
	);
});

/** One row of the conversation. */
export const RowView = memo(function RowView({ row }: { row: ConversationRow }) {
	switch (row.kind) {
		case "user":
			return <UserRowView row={row} />;
		case "assistant":
			return <AssistantRowView row={row} />;
		case "tool":
			return <ToolRowView row={row} />;
		case "approval":
			return <ApprovalView row={row} />;
		case "ask":
			return <AskView row={row} />;
		case "notice":
			return <NoticeView row={row} />;
	}
});

const styles = StyleSheet.create({
	pressed: { opacity: 0.75 },
	userWrap: { alignItems: "flex-end" },
	userBubble: {
		maxWidth: "88%",
		backgroundColor: theme.surface,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 16,
		borderBottomRightRadius: 4,
		paddingHorizontal: 13,
		paddingVertical: 9,
		gap: 3,
	},
	userText: { color: theme.text, fontSize: 15, lineHeight: 21 },
	userMeta: { color: theme.textDim, fontSize: 11 },
	userQueued: { color: theme.amberText, fontSize: 11 },

	assistant: { gap: 6 },
	assistantText: { color: theme.text, fontSize: 15, lineHeight: 22 },
	streamingHint: { color: theme.textDim, fontSize: 13, fontStyle: "italic" },
	cursor: { color: theme.accentBright },
	thinkingWrap: { gap: 4 },
	thinkingToggle: { alignSelf: "flex-start", paddingVertical: 2 },
	thinkingLabel: { color: theme.textDim, fontSize: 12, fontWeight: "600" },

	monoBox: {
		backgroundColor: theme.bg,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 8,
	},
	monoText: { color: theme.textMuted, fontFamily: theme.mono, fontSize: 11.5, lineHeight: 17 },

	toolCard: {
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 10,
		backgroundColor: theme.surfaceMuted,
		overflow: "hidden",
	},
	toolHeader: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, paddingVertical: 8 },
	toolMark: { fontSize: 12, fontWeight: "700", width: 14, textAlign: "center" },
	toolLabel: { color: theme.textSoft, fontSize: 12.5, fontWeight: "600", flexShrink: 0 },
	toolDetail: { color: theme.textDim, fontFamily: theme.mono, fontSize: 11, flex: 1, minWidth: 0 },
	toolDuration: { color: theme.textFaint, fontSize: 11, flexShrink: 0 },
	chevron: { color: theme.textDim, fontSize: 11, flexShrink: 0 },
	toolBody: {
		gap: 8,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: theme.border,
		paddingHorizontal: 10,
		paddingVertical: 9,
	},
	blockLabel: { color: theme.textFaint, fontSize: 10, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 4 },
	abandoned: { color: theme.textDim, fontSize: 11.5 },

	card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
	cardQuiet: { borderColor: theme.border, backgroundColor: theme.surfaceMuted },
	approvalPending: { borderColor: theme.amberBorder, backgroundColor: theme.amberSoft },
	askPending: { borderColor: theme.skyBorder, backgroundColor: theme.skySoft },
	cardHeader: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
	cardKind: { fontSize: 10.5, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase" },
	cardTitle: { color: theme.text, fontSize: 14, fontWeight: "700", flexShrink: 1 },
	cardNote: { color: theme.textDim, fontSize: 11.5 },
	tag: { backgroundColor: theme.border, borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
	tagText: { color: theme.textMuted, fontSize: 10, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
	approvalActions: { gap: 8 },
	noteInput: {
		flex: 1,
		minWidth: 120,
		backgroundColor: theme.bg,
		borderColor: theme.borderStrong,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 7,
		color: theme.text,
		fontSize: 13,
	},
	buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
	resolution: { color: theme.textDim, fontSize: 12, lineHeight: 17 },
	askQuestion: { color: theme.text, fontSize: 15, lineHeight: 21 },
	choiceChips: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
	choiceChip: {
		borderColor: theme.borderStrong,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 8,
		backgroundColor: theme.surface,
		paddingHorizontal: 10,
		paddingVertical: 6,
	},
	choiceChipText: { color: theme.textSoft, fontSize: 13 },
	askRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },

	notice: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 11, paddingVertical: 8, gap: 2 },
	noticeTitle: { fontSize: 12.5, fontWeight: "700" },
	noticeText: { fontSize: 12, lineHeight: 17, opacity: 0.9 },
});
