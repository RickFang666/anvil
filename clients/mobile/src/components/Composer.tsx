import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MessageMode } from "@anvil-agent/client-api";
import { modelOptions, permissionOptions } from "../choices.ts";
import { useStore } from "../store.ts";
import { theme } from "../theme.ts";
import { ChoiceSheet } from "./ChoiceSheet.tsx";

/** Where a message is written: it starts a run, or steers the one that is already at work. */
export function Composer({ draft, onDraft }: { draft: string; onDraft: (value: string) => void }) {
	const insets = useSafeAreaInsets();
	const running = useStore((state) => state.runId !== undefined);
	const send = useStore((state) => state.send);
	const stop = useStore((state) => state.stop);
	const models = useStore((state) => state.models);
	const model = useStore((state) => state.model);
	const setModel = useStore((state) => state.setModel);
	const server = useStore((state) => state.server);
	const permissionMode = useStore((state) => state.permissionMode);
	const setPermissionMode = useStore((state) => state.setPermissionMode);
	const [mode, setMode] = useState<MessageMode>("steer");
	const [sheet, setSheet] = useState<"model" | "permission" | null>(null);

	const modelChoices = modelOptions(models, model);
	const permissionChoices = permissionOptions(server, permissionMode);
	const modelLabel = model ?? models?.default ?? server?.model ?? "Model";
	const permissionLabel = permissionMode ?? server?.permissionMode ?? "Permissions";
	const empty = draft.trim() === "";

	const submit = (): void => {
		const text = draft.trim();
		if (text === "") return;
		onDraft("");
		void send(text, running ? mode : undefined);
	};

	return (
		<View style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 10) }]}>
			<View style={styles.box}>
				<TextInput
					value={draft}
					onChangeText={onDraft}
					placeholder={running ? "Steer the run, or queue a follow-up…" : "Ask Anvil to build, fix or explain…"}
					placeholderTextColor={theme.textFaint}
					selectionColor={theme.accent}
					style={styles.input}
					multiline
					scrollEnabled
				/>
				<View style={styles.toolbar}>
					<View style={styles.left}>
						{running ? (
							<View style={styles.segment}>
								{(["steer", "followUp"] as const).map((value) => (
									<Pressable
										key={value}
										onPress={() => setMode(value)}
										style={[styles.segmentItem, mode === value && styles.segmentActive]}
										accessibilityRole="button"
										accessibilityState={{ selected: mode === value }}
									>
										<Text style={[styles.segmentText, mode === value && styles.segmentTextActive]}>
											{value === "steer" ? "Steer" : "Follow-up"}
										</Text>
									</Pressable>
								))}
							</View>
						) : null}
						<Pressable
							onPress={() => setSheet("model")}
							style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
							accessibilityRole="button"
							accessibilityLabel={`Model: ${modelLabel}`}
						>
							<Text style={styles.pillText} numberOfLines={1}>
								{modelLabel}
							</Text>
							<Text style={styles.pillCaret}>▾</Text>
						</Pressable>
						<Pressable
							onPress={() => setSheet("permission")}
							style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
							accessibilityRole="button"
							accessibilityLabel={`Permission mode: ${permissionLabel}`}
						>
							<Text style={styles.pillText} numberOfLines={1}>
								{permissionLabel}
							</Text>
							<Text style={styles.pillCaret}>▾</Text>
						</Pressable>
					</View>
					<View style={styles.right}>
						{running ? (
							<Pressable
								onPress={() => void stop()}
								style={({ pressed }) => [styles.stop, pressed && styles.pressed]}
								accessibilityRole="button"
								accessibilityLabel="Stop the run"
							>
								<Text style={styles.stopText}>Stop</Text>
							</Pressable>
						) : null}
						<Pressable
							onPress={submit}
							disabled={empty}
							style={({ pressed }) => [styles.sendButton, empty && styles.sendDisabled, pressed && !empty && styles.pressed]}
							accessibilityRole="button"
							accessibilityLabel={running ? (mode === "steer" ? "Steer the run" : "Queue a follow-up") : "Send"}
							accessibilityState={{ disabled: empty }}
						>
							<Text style={[styles.sendText, empty && styles.sendTextDisabled]}>
								{running ? (mode === "steer" ? "Steer" : "Follow-up") : "Send"}
							</Text>
						</Pressable>
					</View>
				</View>
			</View>
			<ChoiceSheet
				visible={sheet === "model"}
				title="Model"
				options={modelChoices}
				selected={model}
				onSelect={(value) => {
					setModel(value);
					setSheet(null);
				}}
				onClose={() => setSheet(null)}
			/>
			<ChoiceSheet
				visible={sheet === "permission"}
				title="Permission mode"
				options={permissionChoices}
				selected={permissionMode}
				onSelect={(value) => {
					setPermissionMode(value);
					setSheet(null);
				}}
				onClose={() => setSheet(null)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	wrap: { paddingHorizontal: 12, paddingTop: 6 },
	box: {
		backgroundColor: theme.surface,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 18,
		paddingTop: 4,
		paddingBottom: 6,
	},
	input: {
		color: theme.text,
		fontSize: 15,
		lineHeight: 21,
		maxHeight: 120,
		minHeight: 40,
		paddingHorizontal: 14,
		paddingTop: 8,
		paddingBottom: 6,
	},
	toolbar: {
		flexDirection: "row",
		flexWrap: "wrap",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 6,
		paddingHorizontal: 8,
	},
	left: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, flexShrink: 1, flexGrow: 1 },
	right: { flexDirection: "row", alignItems: "center", gap: 6, marginLeft: "auto" },
	pressed: { opacity: 0.75 },
	segment: { flexDirection: "row", borderColor: theme.borderStrong, borderWidth: StyleSheet.hairlineWidth, borderRadius: 9, padding: 2 },
	segmentItem: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
	segmentActive: { backgroundColor: theme.border },
	segmentText: { color: theme.textDim, fontSize: 12, fontWeight: "600" },
	segmentTextActive: { color: theme.text },
	pill: {
		flexDirection: "row",
		alignItems: "center",
		gap: 4,
		maxWidth: 150,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 9,
		backgroundColor: theme.bg,
		paddingHorizontal: 8,
		paddingVertical: 5,
	},
	pillText: { color: theme.textMuted, fontSize: 12, flexShrink: 1 },
	pillCaret: { color: theme.textDim, fontSize: 10 },
	stop: {
		borderColor: theme.borderStrong,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 9,
		backgroundColor: theme.surface,
		paddingHorizontal: 10,
		paddingVertical: 6,
	},
	stopText: { color: theme.textSoft, fontSize: 12.5, fontWeight: "600" },
	sendButton: {
		backgroundColor: theme.accent,
		borderRadius: 9,
		paddingHorizontal: 12,
		paddingVertical: 6,
		minWidth: 52,
		alignItems: "center",
	},
	sendDisabled: { backgroundColor: theme.border },
	sendText: { color: theme.accentText, fontSize: 13, fontWeight: "700" },
	sendTextDisabled: { color: theme.textDim },
});
