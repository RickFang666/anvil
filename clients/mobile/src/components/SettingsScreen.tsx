import { useState } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { modelOptions, permissionOptions } from "../choices.ts";
import { useStore } from "../store.ts";
import { theme } from "../theme.ts";
import { ChoiceSheet } from "./ChoiceSheet.tsx";
import { Banner, Button, Screen, SectionLabel, TopBar } from "./ui.tsx";

function SettingRow(props: { label: string; value: string; detail?: string; mono?: boolean; onPress?: () => void }) {
	const body = (
		<View style={styles.settingRow}>
			<View style={styles.settingText}>
				<Text style={styles.settingLabel}>{props.label}</Text>
				<Text style={[styles.settingValue, props.mono === true && styles.mono]} selectable numberOfLines={2}>
					{props.value}
				</Text>
				{props.detail === undefined ? null : <Text style={styles.settingDetail}>{props.detail}</Text>}
			</View>
			{props.onPress === undefined ? null : <Text style={styles.chevron}>›</Text>}
		</View>
	);
	if (props.onPress === undefined) return body;
	return (
		<Pressable
			onPress={props.onPress}
			style={({ pressed }) => [pressed && styles.pressed]}
			accessibilityRole="button"
			accessibilityLabel={`${props.label}: ${props.value}`}
		>
			{body}
		</Pressable>
	);
}

/** The server this phone is connected to, the defaults for new runs, and Disconnect. */
export function SettingsScreen(props: { onBack: () => void; onOpenGateway: () => void }) {
	const insets = useSafeAreaInsets();
	const connection = useStore((state) => state.connection);
	const server = useStore((state) => state.server);
	const models = useStore((state) => state.models);
	const model = useStore((state) => state.model);
	const setModel = useStore((state) => state.setModel);
	const permissionMode = useStore((state) => state.permissionMode);
	const setPermissionMode = useStore((state) => state.setPermissionMode);
	const refreshModels = useStore((state) => state.refreshModels);
	const disconnect = useStore((state) => state.disconnect);
	const notice = useStore((state) => state.notice);
	const dismissNotice = useStore((state) => state.dismissNotice);
	const [sheet, setSheet] = useState<"model" | "permission" | null>(null);

	const modelChoices = modelOptions(models, model);
	const permissionChoices = permissionOptions(server, permissionMode);
	const confirmDisconnect = (): void => {
		const message = "Forget this server on this phone? Your sessions stay on the computer.";
		// React Native Web's Alert does nothing, so a browser gets its own confirm dialog instead.
		if (Platform.OS === "web") {
			if (window.confirm(message)) void disconnect();
			return;
		}
		Alert.alert("Disconnect", message, [
			{ text: "Cancel", style: "cancel" },
			{ text: "Disconnect", style: "destructive", onPress: () => void disconnect() },
		]);
	};

	return (
		<Screen>
			<TopBar title="Settings" onBack={props.onBack} backLabel="Sessions" />
			<ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}>
				{notice === undefined ? null : <Banner tone="error" text={notice} onDismiss={dismissNotice} />}
				<View style={styles.section}>
					<SectionLabel>Server</SectionLabel>
					<View style={styles.card}>
						<SettingRow label="Address" value={connection?.base ?? "—"} mono />
						{connection?.deviceName === undefined ? null : (
							<>
								<View style={styles.divider} />
								<SettingRow
									label="Device"
									value={`Paired as ${connection.deviceName}`}
									detail="This phone has a token of its own; revoking it on the server leaves other devices paired."
								/>
							</>
						)}
						<View style={styles.divider} />
						<SettingRow label="Workspace" value={server?.cwd ?? "—"} mono />
						<View style={styles.divider} />
						<SettingRow
							label="Gateway"
							value="Health, pool and usage"
							detail={models?.source === "gateway" ? "Models come from the gateway." : "Models come from the server."}
							onPress={props.onOpenGateway}
						/>
					</View>
					<Button label="Disconnect" variant="danger" onPress={confirmDisconnect} style={styles.action} />
				</View>
				<View style={styles.section}>
					<SectionLabel>New runs</SectionLabel>
					<View style={styles.card}>
						<SettingRow
							label="Model"
							value={model ?? models?.default ?? server?.model ?? "—"}
							mono
							onPress={() => setSheet("model")}
						/>
						<View style={styles.divider} />
						<SettingRow
							label="Permission mode"
							value={permissionMode ?? server?.permissionMode ?? "—"}
							detail="How much a run may do without asking."
							onPress={() => setSheet("permission")}
						/>
					</View>
					<Button
						label="Refresh models"
						variant="secondary"
						onPress={() => void refreshModels()}
						style={styles.action}
					/>
				</View>
				<View style={styles.section}>
					<SectionLabel>About</SectionLabel>
					<View style={styles.about}>
						<Text style={styles.aboutTitle}>
							Anvil mobile <Text style={styles.aboutVersion}>0.1.1</Text>
						</Text>
						<Text style={styles.aboutText}>
							A native phone client for the control API of anvil ui. It runs no agent of its own: the workspace, the
							gateway and the sessions stay on the computer it is connected to.
						</Text>
						<Text style={styles.aboutText}>Part of Anvil · MIT</Text>
					</View>
				</View>
			</ScrollView>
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
		</Screen>
	);
}

const styles = StyleSheet.create({
	content: { paddingHorizontal: 16, paddingTop: 16, gap: 22 },
	section: { gap: 8 },
	card: {
		backgroundColor: theme.surface,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 14,
		overflow: "hidden",
	},
	divider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.border, marginLeft: 14 },
	settingRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
	pressed: { backgroundColor: theme.border },
	settingText: { flex: 1, minWidth: 0, gap: 2 },
	settingLabel: { color: theme.textDim, fontSize: 11, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase" },
	settingValue: { color: theme.text, fontSize: 14.5 },
	settingDetail: { color: theme.textDim, fontSize: 12, lineHeight: 17 },
	mono: { fontFamily: theme.mono, fontSize: 13 },
	chevron: { color: theme.textDim, fontSize: 20, lineHeight: 22 },
	action: { marginTop: 2 },
	about: {
		backgroundColor: theme.surfaceMuted,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 14,
		padding: 14,
		gap: 8,
	},
	aboutTitle: { color: theme.text, fontSize: 14.5, fontWeight: "700" },
	aboutVersion: { color: theme.textDim, fontWeight: "500", fontFamily: theme.mono, fontSize: 12.5 },
	aboutText: { color: theme.textMuted, fontSize: 12.5, lineHeight: 18 },
});
