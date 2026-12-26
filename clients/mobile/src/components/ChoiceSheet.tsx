import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { theme } from "../theme.ts";

/** One thing a sheet lets the person pick. */
export interface ChoiceOption {
	value: string;
	label: string;
	detail?: string;
}

/** A bottom sheet of choices: React Native has no native select, so model and permission pickers use this. */
export function ChoiceSheet(props: {
	visible: boolean;
	title: string;
	options: ChoiceOption[];
	selected?: string;
	onSelect: (value: string) => void;
	onClose: () => void;
}) {
	const insets = useSafeAreaInsets();
	return (
		<Modal visible={props.visible} transparent animationType="slide" onRequestClose={props.onClose} statusBarTranslucent>
			<View style={styles.wrap}>
				<Pressable style={styles.backdrop} onPress={props.onClose} accessibilityLabel="Close" accessibilityRole="button" />
				<View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]}>
					<View style={styles.handle} />
					<View style={styles.header}>
						<Text style={styles.title}>{props.title}</Text>
						<Pressable onPress={props.onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
							<Text style={styles.close}>Done</Text>
						</Pressable>
					</View>
					<ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
						{props.options.length === 0 ? <Text style={styles.empty}>Nothing to choose from yet.</Text> : null}
						{props.options.map((option) => {
							const active = option.value === props.selected;
							return (
								<Pressable
									key={option.value}
									onPress={() => props.onSelect(option.value)}
									style={({ pressed }) => [styles.option, pressed && styles.optionPressed]}
									accessibilityRole="button"
									accessibilityState={{ selected: active }}
									accessibilityLabel={option.detail === undefined ? option.label : `${option.label}, ${option.detail}`}
								>
									<View style={styles.optionText}>
										<Text style={[styles.optionLabel, active && styles.optionLabelActive]} numberOfLines={2}>
											{option.label}
										</Text>
										{option.detail === undefined ? null : (
											<Text style={styles.optionDetail} numberOfLines={1}>
												{option.detail}
											</Text>
										)}
									</View>
									{active ? <Text style={styles.check}>✓</Text> : null}
								</Pressable>
							);
						})}
					</ScrollView>
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	wrap: { flex: 1, justifyContent: "flex-end" },
	backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: theme.scrim },
	sheet: {
		backgroundColor: theme.surface,
		borderTopLeftRadius: 20,
		borderTopRightRadius: 20,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderColor: theme.borderStrong,
		maxHeight: "72%",
	},
	handle: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: theme.borderStrong, marginTop: 8 },
	header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18, paddingVertical: 12 },
	title: { color: theme.text, fontSize: 16, fontWeight: "700" },
	close: { color: theme.accentBright, fontSize: 14, fontWeight: "600" },
	list: { paddingHorizontal: 10 },
	empty: { color: theme.textDim, fontSize: 13, padding: 16, textAlign: "center" },
	option: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 12, borderRadius: 12 },
	optionPressed: { backgroundColor: theme.border },
	optionText: { flex: 1, minWidth: 0, gap: 2 },
	optionLabel: { color: theme.textSoft, fontSize: 14.5, fontWeight: "500" },
	optionLabelActive: { color: theme.text, fontWeight: "700" },
	optionDetail: { color: theme.textDim, fontSize: 12 },
	check: { color: theme.accentBright, fontSize: 16, fontWeight: "700" },
});
