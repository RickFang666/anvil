import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, BackHandler, Platform, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ConnectScreen } from "./src/components/ConnectScreen.tsx";
import { ConversationScreen } from "./src/components/ConversationScreen.tsx";
import { GatewayScreen } from "./src/components/GatewayScreen.tsx";
import { SessionsScreen } from "./src/components/SessionsScreen.tsx";
import { SettingsScreen } from "./src/components/SettingsScreen.tsx";
import { useStore } from "./src/store.ts";
import { theme } from "./src/theme.ts";

type Route = "sessions" | "conversation" | "settings" | "gateway";

/** Connect → sessions → conversation, with settings and the gateway beside them. */
export default function App() {
	const hydrated = useStore((state) => state.hydrated);
	const connection = useStore((state) => state.connection);
	const server = useStore((state) => state.server);
	const connecting = useStore((state) => state.connecting);
	const reconnecting = useStore((state) => state.reconnecting);
	const connectError = useStore((state) => state.connectError);
	const hydrate = useStore((state) => state.hydrate);
	const [route, setRoute] = useState<Route>("sessions");

	const connected = connection !== undefined && server !== undefined;

	useEffect(() => {
		void hydrate();
	}, [hydrate]);

	// Disconnecting leaves the connected screens; the next connection starts on its sessions.
	useEffect(() => {
		if (!connected) setRoute("sessions");
	}, [connected]);

	useEffect(() => {
		// A browser has no hardware back button, and React Native Web logs an error if BackHandler is used.
		if (Platform.OS === "web") return;
		const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
			if (!connected || route === "sessions") return false;
			setRoute("sessions");
			return true;
		});
		return () => subscription.remove();
	}, [connected, route]);

	let content: ReactNode;
	if (!hydrated) {
		content = (
			<View style={styles.center}>
				<ActivityIndicator color={theme.accent} />
			</View>
		);
	} else if (!connected && connection !== undefined && reconnecting && connecting && connectError === undefined) {
		content = (
			<View style={styles.center}>
				<ActivityIndicator color={theme.accent} />
				<Text style={styles.centerText}>Connecting to {connection.base}…</Text>
			</View>
		);
	} else if (!connected) {
		content = <ConnectScreen />;
	} else if (route === "conversation") {
		content = <ConversationScreen onBack={() => setRoute("sessions")} />;
	} else if (route === "settings") {
		content = <SettingsScreen onBack={() => setRoute("sessions")} onOpenGateway={() => setRoute("gateway")} />;
	} else if (route === "gateway") {
		content = <GatewayScreen onBack={() => setRoute("settings")} />;
	} else {
		content = (
			<SessionsScreen
				onOpenConversation={() => setRoute("conversation")}
				onOpenSettings={() => setRoute("settings")}
				onOpenGateway={() => setRoute("gateway")}
			/>
		);
	}

	return (
		<SafeAreaProvider>
			<StatusBar style="light" />
			<View style={styles.root}>{content}</View>
		</SafeAreaProvider>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: theme.bg },
	center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
	centerText: { color: theme.textMuted, fontSize: 13, textAlign: "center" },
});
