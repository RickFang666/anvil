import { useEffect, useMemo, useState } from "react";
import { FlatList, Platform, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { SessionMatch, SessionSummary } from "@anvil-agent/client-api";
import { messageOf, relativeTime } from "../format.ts";
import { useStore } from "../store.ts";
import { theme } from "../theme.ts";
import { Banner, Button, EmptyState, Screen, TopBar } from "./ui.tsx";

/** The model of a session summary, whatever shape the session file wrote it in. */
function modelIdOf(model: unknown): string {
	if (typeof model === "string") return model;
	if (typeof model === "object" && model !== null) {
		const record = model as { id?: unknown; model?: unknown; modelId?: unknown };
		for (const value of [record.id, record.model, record.modelId]) {
			if (typeof value === "string" && value !== "") return value;
		}
	}
	return "";
}

function SessionRow({ session, onPress }: { session: SessionSummary; onPress: () => void }) {
	const modelId = modelIdOf(session.model);
	return (
		<Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} accessibilityRole="button">
			<View style={styles.rowTop}>
				<Text style={styles.rowTitle} numberOfLines={2}>
					{session.title ?? "Untitled session"}
				</Text>
				<Text style={styles.rowTime}>{relativeTime(session.updatedAt)}</Text>
			</View>
			<View style={styles.rowMeta}>
				{modelId === "" ? null : (
					<>
						<Text style={styles.rowModel} numberOfLines={1}>
							{modelId}
						</Text>
						<Text style={styles.rowDot}>·</Text>
					</>
				)}
				<Text style={styles.rowCount}>
					{session.messages} {session.messages === 1 ? "message" : "messages"}
				</Text>
			</View>
		</Pressable>
	);
}

function MatchRow({ match, onPress }: { match: SessionMatch; onPress: () => void }) {
	return (
		<Pressable onPress={onPress} style={({ pressed }) => [styles.match, pressed && styles.rowPressed]} accessibilityRole="button">
			<View style={styles.rowTop}>
				<Text style={styles.matchTitle} numberOfLines={1}>
					{match.title ?? match.sessionId}
				</Text>
				<Text style={styles.rowTime}>{relativeTime(match.timestamp)}</Text>
			</View>
			<Text style={styles.matchSnippet} numberOfLines={2}>
				{match.snippet}
			</Text>
			<Text style={styles.matchRole}>{match.role}</Text>
		</Pressable>
	);
}

/** The sessions of the workspace, newest first: search filters them locally and asks the server for matching messages. */
export function SessionsScreen(props: { onOpenConversation: () => void; onOpenSettings: () => void; onOpenGateway: () => void }) {
	const insets = useSafeAreaInsets();
	const sessions = useStore((state) => state.sessions);
	const server = useStore((state) => state.server);
	const notice = useStore((state) => state.notice);
	const dismissNotice = useStore((state) => state.dismissNotice);
	const refreshSessions = useStore((state) => state.refreshSessions);
	const openSession = useStore((state) => state.openSession);
	const newSession = useStore((state) => state.newSession);
	const searchSessions = useStore((state) => state.searchSessions);
	const [query, setQuery] = useState("");
	const [refreshing, setRefreshing] = useState(false);
	const [matches, setMatches] = useState<SessionMatch[]>([]);
	const [searching, setSearching] = useState(false);
	const [searchError, setSearchError] = useState<string | undefined>(undefined);

	const needle = query.trim().toLowerCase();
	const filtered = useMemo(
		() =>
			sessions
				.filter((session) => {
					if (needle === "") return true;
					const modelId = modelIdOf(session.model).toLowerCase();
					return (
						(session.title ?? "").toLowerCase().includes(needle) ||
						session.id.toLowerCase().includes(needle) ||
						modelId.includes(needle)
					);
				})
				.sort((left, right) => right.updatedAt - left.updatedAt),
		[sessions, needle],
	);

	// Searching on the server looks inside the messages of the sessions too, not only at their titles.
	useEffect(() => {
		const trimmed = query.trim();
		if (trimmed === "") {
			setMatches([]);
			setSearching(false);
			setSearchError(undefined);
			return;
		}
		const controller = new AbortController();
		setSearching(true);
		setSearchError(undefined);
		const timer = setTimeout(() => {
			searchSessions(trimmed, controller.signal).then(
				(found) => {
					if (controller.signal.aborted) return;
					setMatches(found);
					setSearching(false);
				},
				(error: unknown) => {
					if (controller.signal.aborted) return;
					setMatches([]);
					setSearching(false);
					setSearchError(messageOf(error));
				},
			);
		}, 250);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [query, searchSessions, sessions]);

	const refresh = async (): Promise<void> => {
		setRefreshing(true);
		await refreshSessions();
		setRefreshing(false);
	};

	const pick = (id: string): void => {
		void openSession(id);
		props.onOpenConversation();
	};

	const create = (): void => {
		newSession();
		props.onOpenConversation();
	};

	const header =
		needle === "" ? undefined : (
			<View style={styles.matches}>
				<Text style={styles.sectionLabel}>
					{searching ? "Searching messages…" : matches.length === 0 ? "Messages" : `Messages · ${matches.length}`}
				</Text>
				{searchError === undefined ? null : <Text style={styles.searchError}>Search failed: {searchError}</Text>}
				{!searching && searchError === undefined && matches.length === 0 ? (
					<Text style={styles.noMatches}>No messages hold “{query.trim()}”.</Text>
				) : null}
				{matches.slice(0, 20).map((match) => (
					<MatchRow key={`${match.sessionId}:${match.entryId}`} match={match} onPress={() => pick(match.sessionId)} />
				))}
				{matches.length === 0 ? null : <View style={styles.matchesDivider} />}
			</View>
		);

	return (
		<Screen>
			<TopBar
				title="Sessions"
				subtitle={server?.cwd}
				right={
					<View style={styles.topActions}>
						{/* A browser has no pull-to-refresh, so it gets a button instead. */}
						{Platform.OS === "web" ? (
							<Button label="Refresh" variant="ghost" small onPress={() => void refresh()} />
						) : null}
						<Button label="Gateway" variant="ghost" small onPress={props.onOpenGateway} />
						<Button label="Settings" variant="ghost" small onPress={props.onOpenSettings} />
					</View>
				}
			/>
			<View style={styles.searchWrap}>
				<TextInput
					value={query}
					onChangeText={setQuery}
					placeholder="Search sessions and messages"
					placeholderTextColor={theme.textFaint}
					selectionColor={theme.accent}
					style={styles.search}
					autoCapitalize="none"
					autoCorrect={false}
					returnKeyType="search"
				/>
				{query === "" ? null : (
					<Pressable onPress={() => setQuery("")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
						<Text style={styles.clear}>✕</Text>
					</Pressable>
				)}
			</View>
			{notice === undefined ? null : <Banner tone="error" text={notice} onDismiss={dismissNotice} style={styles.banner} />}
			<FlatList
				data={filtered}
				keyExtractor={(session) => session.id}
				renderItem={({ item }) => <SessionRow session={item} onPress={() => pick(item.id)} />}
				ListHeaderComponent={header ?? undefined}
				ListEmptyComponent={
					needle === "" ? (
						<EmptyState
							title="No sessions yet"
							text="Start a new session and describe a task; the conversation is kept on the server."
						/>
					) : (
						<EmptyState title="No matching sessions" text="Try another search, or start a new session." />
					)
				}
				refreshControl={
					<RefreshControl
						refreshing={refreshing}
						onRefresh={() => void refresh()}
						tintColor={theme.accent}
						colors={[theme.accent]}
						progressBackgroundColor={theme.surface}
					/>
				}
				contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 96 }]}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
			/>
			<Pressable
				onPress={create}
				style={({ pressed }) => [styles.fab, { bottom: insets.bottom + 20 }, pressed && styles.fabPressed]}
				accessibilityRole="button"
				accessibilityLabel="New session"
			>
				<Text style={styles.fabText}>+ New session</Text>
			</Pressable>
		</Screen>
	);
}

const styles = StyleSheet.create({
	topActions: { flexDirection: "row", alignItems: "center", gap: 2 },
	searchWrap: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		marginHorizontal: 14,
		marginTop: 12,
		marginBottom: 4,
		paddingHorizontal: 12,
		borderRadius: 12,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: theme.border,
		backgroundColor: theme.surface,
	},
	search: { flex: 1, color: theme.text, fontSize: 14.5, paddingVertical: 10 },
	clear: { color: theme.textDim, fontSize: 13, fontWeight: "700", paddingHorizontal: 2 },
	banner: { marginHorizontal: 14, marginTop: 8 },
	list: { paddingTop: 6 },
	row: {
		paddingHorizontal: 16,
		paddingVertical: 12,
		gap: 4,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: theme.border,
	},
	rowPressed: { backgroundColor: theme.surface },
	rowTop: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
	rowTitle: { flex: 1, color: theme.text, fontSize: 15, fontWeight: "600", lineHeight: 20 },
	rowTime: { color: theme.textDim, fontSize: 11.5, marginTop: 2, flexShrink: 0 },
	rowMeta: { flexDirection: "row", alignItems: "center", gap: 6 },
	rowModel: { color: theme.textMuted, fontFamily: theme.mono, fontSize: 11.5, flexShrink: 1 },
	rowDot: { color: theme.textFaint, fontSize: 11.5 },
	rowCount: { color: theme.textDim, fontSize: 11.5 },

	matches: { paddingBottom: 4 },
	sectionLabel: {
		color: theme.textDim,
		fontSize: 11,
		fontWeight: "700",
		letterSpacing: 0.8,
		textTransform: "uppercase",
		paddingHorizontal: 16,
		paddingTop: 10,
		paddingBottom: 6,
	},
	searchError: { color: theme.danger, fontSize: 12, paddingHorizontal: 16, paddingBottom: 6 },
	noMatches: { color: theme.textDim, fontSize: 12.5, paddingHorizontal: 16, paddingBottom: 8 },
	match: { paddingHorizontal: 16, paddingVertical: 9, gap: 3 },
	matchTitle: { flex: 1, color: theme.textSoft, fontSize: 13.5, fontWeight: "600" },
	matchSnippet: { color: theme.textMuted, fontSize: 12.5, lineHeight: 17 },
	matchRole: { color: theme.textFaint, fontSize: 10.5, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
	matchesDivider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.borderStrong, marginTop: 4 },

	fab: {
		position: "absolute",
		right: 18,
		backgroundColor: theme.accent,
		borderRadius: 999,
		paddingHorizontal: 18,
		paddingVertical: 12,
		shadowColor: "#000",
		shadowOpacity: 0.4,
		shadowRadius: 10,
		shadowOffset: { width: 0, height: 4 },
		elevation: 6,
	},
	fabPressed: { opacity: 0.85 },
	fabText: { color: theme.accentText, fontSize: 14, fontWeight: "700" },
});
