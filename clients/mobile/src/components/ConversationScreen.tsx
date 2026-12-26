import { useEffect, useRef, useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	KeyboardAvoidingView,
	Platform,
	Pressable,
	StyleSheet,
	Text,
	View,
	type NativeScrollEvent,
	type NativeSyntheticEvent,
} from "react-native";
import type { ConversationRow, TodoItem } from "@anvil-agent/client-api";
import { useStore } from "../store.ts";
import { theme } from "../theme.ts";
import { Composer } from "./Composer.tsx";
import { RowView } from "./Rows.tsx";
import { Banner, Button, EmptyState, Pill, Screen, TopBar, type PillTone } from "./ui.tsx";

const SUGGESTIONS = [
	"Explain how this project is put together",
	"Run the tests and fix what fails",
	"Review the changes on this branch",
	"Write a README for this repository",
];

/** How far from the end still counts as following the stream. */
const FOLLOW_SLOP = 96;

const STATUS_PILLS: Record<string, { label: string; tone: PillTone }> = {
	running: { label: "Running", tone: "amber" },
	done: { label: "Done", tone: "success" },
	error: { label: "Failed", tone: "danger" },
	cancelled: { label: "Stopped", tone: "neutral" },
};

/** The todo list the run keeps, as a strip above the composer. */
function TodoStrip({ todos }: { todos: TodoItem[] }) {
	const [open, setOpen] = useState(false);
	const done = todos.filter((todo) => todo.status === "completed").length;
	const active = todos.find((todo) => todo.status === "in_progress");
	return (
		<View style={styles.todoWrap}>
			<View style={styles.todoCard}>
				<Pressable
					onPress={() => setOpen((value) => !value)}
					style={styles.todoHeader}
					accessibilityRole="button"
					accessibilityState={{ expanded: open }}
				>
					<Text style={styles.todoTitle}>Todos</Text>
					<Text style={styles.todoCount}>
						{done}/{todos.length}
					</Text>
					{active === undefined ? null : (
						<Text style={styles.todoActive} numberOfLines={1}>
							· {active.content}
						</Text>
					)}
					<Text style={styles.todoChevron}>{open ? "▾" : "▸"}</Text>
				</Pressable>
				{open ? (
					<View style={styles.todoList}>
						{todos.map((todo, index) => (
							<Text
								key={`${index}:${todo.content}`}
								style={[styles.todoItem, todo.status === "completed" && styles.todoDone]}
							>
								{todo.status === "completed" ? "✓ " : todo.status === "in_progress" ? "◌ " : "○ "}
								{todo.content}
							</Text>
						))}
					</View>
				) : null}
			</View>
		</View>
	);
}

/** One session's conversation: the transcript, the run followed live, and the composer under it. */
export function ConversationScreen({ onBack }: { onBack: () => void }) {
	const conversation = useStore((state) => state.conversation);
	const runId = useStore((state) => state.runId);
	const loading = useStore((state) => state.loading);
	const notice = useStore((state) => state.notice);
	const dismissNotice = useStore((state) => state.dismissNotice);
	const sessions = useStore((state) => state.sessions);
	const model = useStore((state) => state.model);
	const server = useStore((state) => state.server);
	const reload = useStore((state) => state.reload);
	const [draft, setDraft] = useState("");
	const listRef = useRef<FlatList<ConversationRow>>(null);
	const follow = useRef(true);

	const rows = conversation.rows;
	const rowsRef = useRef(rows);
	rowsRef.current = rows;
	const running = runId !== undefined;
	const status = running ? "running" : conversation.status;
	const sessionTitle = sessions.find((session) => session.id === conversation.sessionId)?.title;
	const firstUser = rows.find((row) => row.kind === "user");
	const title =
		sessionTitle ?? (firstUser !== undefined && firstUser.kind === "user" ? firstUser.text : "New session");
	const subtitle = model ?? server?.model;
	const statusPill = STATUS_PILLS[status];

	const scrollToEnd = (): void => {
		if (rowsRef.current.length > 0) listRef.current?.scrollToEnd({ animated: false });
	};

	useEffect(() => {
		follow.current = true;
		const timer = setTimeout(scrollToEnd, 0);
		return () => clearTimeout(timer);
	}, [conversation.sessionId]);

	const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
		const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
		follow.current = contentSize.height - contentOffset.y - layoutMeasurement.height < FOLLOW_SLOP;
	};

	const onContentSizeChange = (): void => {
		if (follow.current) scrollToEnd();
	};

	return (
		<Screen>
			<TopBar
				title={title}
				subtitle={subtitle}
				onBack={onBack}
				backLabel="Sessions"
				right={
					<View style={styles.headerRight}>
						{statusPill === undefined ? null : <Pill label={statusPill.label} tone={statusPill.tone} />}
						{!running && conversation.sessionId !== undefined ? (
							<Button label="Reload" variant="ghost" small onPress={() => void reload()} />
						) : null}
					</View>
				}
			/>
			<KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
				<FlatList
					ref={listRef}
					data={rows}
					keyExtractor={(row) => row.id}
					renderItem={({ item }) => <RowView row={item} />}
					contentContainerStyle={[styles.list, rows.length === 0 && styles.listEmpty]}
					ListEmptyComponent={
						loading ? (
							<View style={styles.loading}>
								<ActivityIndicator color={theme.accent} />
								<Text style={styles.loadingText}>Loading the session…</Text>
							</View>
						) : (
							<EmptyState title="What should Anvil build?" text="Describe a task, or start from one of these.">
								<View style={styles.suggestions}>
									{SUGGESTIONS.map((text) => (
										<Pressable
											key={text}
											onPress={() => setDraft(text)}
											style={({ pressed }) => [styles.suggestion, pressed && styles.suggestionPressed]}
											accessibilityRole="button"
										>
											<Text style={styles.suggestionText}>{text}</Text>
										</Pressable>
									))}
								</View>
							</EmptyState>
						)
					}
					onScroll={onScroll}
					scrollEventThrottle={16}
					onContentSizeChange={onContentSizeChange}
					keyboardShouldPersistTaps="handled"
					keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
				/>
				{notice === undefined ? null : <Banner tone="error" text={notice} onDismiss={dismissNotice} style={styles.banner} />}
				{conversation.todos.length > 0 ? <TodoStrip todos={conversation.todos} /> : null}
				<Composer draft={draft} onDraft={setDraft} />
			</KeyboardAvoidingView>
		</Screen>
	);
}

const styles = StyleSheet.create({
	flex: { flex: 1 },
	headerRight: { flexDirection: "row", alignItems: "center", gap: 4 },
	list: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 18, gap: 12 },
	listEmpty: { flexGrow: 1, justifyContent: "center" },
	loading: { alignItems: "center", gap: 10, paddingVertical: 40 },
	loadingText: { color: theme.textDim, fontSize: 13 },
	suggestions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, marginTop: 8 },
	suggestion: {
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 999,
		backgroundColor: theme.surface,
		paddingHorizontal: 12,
		paddingVertical: 8,
	},
	suggestionPressed: { borderColor: theme.amberBorder },
	suggestionText: { color: theme.textSoft, fontSize: 12.5 },
	banner: { marginHorizontal: 12, marginBottom: 6 },
	todoWrap: { paddingHorizontal: 12, paddingBottom: 6 },
	todoCard: {
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 10,
		backgroundColor: theme.surfaceMuted,
		overflow: "hidden",
	},
	todoHeader: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 11, paddingVertical: 7 },
	todoTitle: { color: theme.textSoft, fontSize: 12, fontWeight: "600" },
	todoCount: { color: theme.textDim, fontSize: 12 },
	todoActive: { color: theme.textDim, fontSize: 12, flex: 1, minWidth: 0 },
	todoChevron: { color: theme.textDim, fontSize: 11, marginLeft: "auto" },
	todoList: {
		gap: 5,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: theme.border,
		paddingHorizontal: 11,
		paddingVertical: 8,
	},
	todoItem: { color: theme.textSoft, fontSize: 12.5, lineHeight: 17 },
	todoDone: { color: theme.textDim, textDecorationLine: "line-through" },
});
