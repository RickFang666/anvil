import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useStore, type Connection } from "../store.ts";
import { theme } from "../theme.ts";
import { Banner, Button, Field, Screen } from "./ui.tsx";

const PAIR_COMMAND = "anvil ui --host 0.0.0.0 --pair";
const TOKEN_COMMAND = "anvil ui --host 0.0.0.0 --token <token>";

type Mode = "pair" | "token";

const MODES: { mode: Mode; label: string }[] = [
	{ mode: "pair", label: "Pair with code" },
	{ mode: "token", label: "Token" },
];

/**
 * What the fields start with: the remembered connection, or on the web preview `?server=` and
 * `?token=` from the page's address (the same parameters the web client takes).
 */
function initialFields(connection: Connection | undefined): { base: string; token: string; name: string } {
	if (Platform.OS === "web" && typeof window !== "undefined") {
		const params = new URLSearchParams(window.location.search);
		const server = params.get("server");
		const token = params.get("token");
		if (server !== null && server !== "") {
			return { base: server, token: token ?? "", name: connection?.deviceName ?? "" };
		}
		if (token !== null && token !== "") {
			return { base: connection?.base ?? "", token, name: connection?.deviceName ?? "" };
		}
	}
	return { base: connection?.base ?? "", token: connection?.token ?? "", name: connection?.deviceName ?? "" };
}

/**
 * The first screen: where the server is, and how this phone is let in — a single-use pairing code
 * from `anvil ui --pair` that becomes a device token of its own, or the shared token the server was
 * started with.
 */
export function ConnectScreen() {
	const connection = useStore((state) => state.connection);
	const connecting = useStore((state) => state.connecting);
	const connectError = useStore((state) => state.connectError);
	const connect = useStore((state) => state.connect);
	const pair = useStore((state) => state.pair);
	const clearConnectError = useStore((state) => state.clearConnectError);
	const [initial] = useState(() => initialFields(connection));
	const [mode, setMode] = useState<Mode>(() =>
		connection?.token !== undefined && connection.deviceName === undefined ? "token" : "pair",
	);
	const [base, setBase] = useState(initial.base);
	const [token, setToken] = useState(initial.token);
	const [code, setCode] = useState("");
	const [name, setName] = useState(initial.name);

	const selectMode = (next: Mode): void => {
		if (connecting || next === mode) return;
		setMode(next);
		clearConnectError();
	};

	const submit = (): void => {
		if (connecting) return;
		if (mode === "pair") void pair(base, code, name);
		else void connect(base, token);
	};

	const pairing = mode === "pair";

	return (
		<Screen>
			<KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
				<ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
					<View style={styles.brand}>
						<Text style={styles.name}>Anvil</Text>
						<Text style={styles.tagline}>
							Connect to the Anvil server on your computer. The workspace, the agent and its sessions stay there; this
							phone is the window.
						</Text>
					</View>
					<View style={styles.form}>
						<View style={styles.modeRow} accessibilityRole="tablist">
							{MODES.map((option) => {
								const active = mode === option.mode;
								return (
									<Pressable
										key={option.mode}
										onPress={() => selectMode(option.mode)}
										disabled={connecting}
										accessibilityRole="tab"
										accessibilityState={{ selected: active, disabled: connecting }}
										style={[styles.modeButton, active && styles.modeButtonActive]}
									>
										<Text style={[styles.modeText, active && styles.modeTextActive]}>{option.label}</Text>
									</Pressable>
								);
							})}
						</View>
						<Field
							label="Server URL"
							value={base}
							onChangeText={setBase}
							placeholder="http://192.168.1.10:8788"
							autoCapitalize="none"
							autoCorrect={false}
							keyboardType="url"
							inputMode="url"
							returnKeyType="next"
							editable={!connecting}
						/>
						{pairing ? (
							<>
								<Field
									label="Pairing code"
									value={code}
									onChangeText={setCode}
									placeholder="ABCD-EFGH"
									hint="The code `anvil ui --pair` printed on the computer. It works once and expires in a few minutes."
									autoCapitalize="characters"
									autoCorrect={false}
									autoComplete="off"
									maxLength={12}
									returnKeyType="next"
									editable={!connecting}
									style={styles.codeInput}
								/>
								<Field
									label="Device name"
									value={name}
									onChangeText={setName}
									placeholder="Phone"
									hint="Optional — how this phone shows up in the server's device list."
									autoCapitalize="words"
									autoCorrect={false}
									maxLength={64}
									returnKeyType="go"
									editable={!connecting}
									onSubmitEditing={submit}
								/>
							</>
						) : (
							<Field
								label="Token"
								value={token}
								onChangeText={setToken}
								placeholder="optional — only when the server was started with --token"
								autoCapitalize="none"
								autoCorrect={false}
								returnKeyType="go"
								editable={!connecting}
								onSubmitEditing={submit}
							/>
						)}
						{connectError === undefined ? null : (
							<Banner
								tone="error"
								title={pairing ? "Could not pair" : "Could not connect"}
								text={connectError}
							/>
						)}
						<Button
							label={connecting ? (pairing ? "Pairing…" : "Connecting…") : pairing ? "Pair and connect" : "Connect"}
							variant="primary"
							busy={connecting}
							onPress={submit}
							style={styles.connectButton}
						/>
					</View>
					<View style={styles.hintCard}>
						<Text style={styles.hintTitle}>Start the server on your computer</Text>
						<Text style={styles.hintCode} selectable>
							{pairing ? PAIR_COMMAND : TOKEN_COMMAND}
						</Text>
						{pairing ? (
							<Text style={styles.hintText}>
								--pair prints a one-time code; type it above and this phone gets a token of its own, which can be
								revoked on the computer without touching any other device. --host 0.0.0.0 lets the phone reach the
								server on the same Wi-Fi or a VPN back home. Plain http is fine on a local network; use https when the
								server is somewhere else.
							</Text>
						) : (
							<Text style={styles.hintText}>
								Use the computer's address on your local network — the same Wi-Fi, or a VPN back home. --host 0.0.0.0
								lets the phone reach it, and --token asks every client for the token above. Plain http is fine on a
								local network; use https when the server is somewhere else.
							</Text>
						)}
					</View>
				</ScrollView>
			</KeyboardAvoidingView>
		</Screen>
	);
}

const styles = StyleSheet.create({
	flex: { flex: 1 },
	content: { paddingHorizontal: 20, paddingTop: 36, paddingBottom: 32, gap: 24 },
	brand: { gap: 8 },
	name: { color: theme.text, fontSize: 34, fontWeight: "800", letterSpacing: -0.5 },
	tagline: { color: theme.textMuted, fontSize: 14, lineHeight: 21 },
	form: { gap: 14 },
	modeRow: {
		flexDirection: "row",
		backgroundColor: theme.surfaceMuted,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 12,
		padding: 3,
		gap: 3,
	},
	modeButton: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 9, paddingVertical: 9 },
	modeButtonActive: { backgroundColor: theme.surface, borderColor: theme.borderStrong, borderWidth: StyleSheet.hairlineWidth },
	modeText: { color: theme.textMuted, fontSize: 13, fontWeight: "600" },
	modeTextActive: { color: theme.text },
	codeInput: { fontFamily: theme.mono, letterSpacing: 1.5, fontSize: 17 },
	connectButton: { marginTop: 4, minHeight: 46 },
	hintCard: {
		backgroundColor: theme.surfaceMuted,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 14,
		padding: 14,
		gap: 8,
	},
	hintTitle: { color: theme.textDim, fontSize: 11, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase" },
	hintCode: { color: theme.amberText, fontFamily: theme.mono, fontSize: 12.5, lineHeight: 18 },
	hintText: { color: theme.textDim, fontSize: 12.5, lineHeight: 18 },
});
