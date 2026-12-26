import { useEffect, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { GatewayPoolView, GatewayUsageView } from "@anvil-agent/client-api";
import { formatTokens, messageOf, pretty } from "../format.ts";
import { useStore, type GatewaySnapshot } from "../store.ts";
import { theme } from "../theme.ts";
import { Banner, Button, Pill, Screen, SectionLabel, TopBar } from "./ui.tsx";

function healthOk(health: unknown): boolean | undefined {
	if (typeof health === "object" && health !== null && typeof (health as { ok?: unknown }).ok === "boolean") {
		return (health as { ok: boolean }).ok;
	}
	return undefined;
}

function PoolSection({ pool }: { pool: GatewayPoolView }) {
	return (
		<>
			<Text style={styles.caption}>
				Strategy {pool.strategy} · cooldown {Math.round(pool.cooldownMs / 1000)} s
			</Text>
			{pool.accounts.map((account) => (
				<View key={account.id} style={styles.row}>
					<View style={styles.rowTop}>
						<Text style={styles.rowTitle} numberOfLines={1}>
							{account.id}
						</Text>
						<Text style={styles.rowMeta}>{account.provider}</Text>
					</View>
					<Text style={styles.rowDetail}>
						weight {account.weight} · in flight {account.inFlight}
						{account.maxConcurrent === undefined ? "" : ` / ${account.maxConcurrent}`}
						{account.lastStatus === undefined ? "" : ` · last HTTP ${account.lastStatus}`}
						{account.coolingUntil > Date.now()
							? ` · cooling until ${new Date(account.coolingUntil).toLocaleTimeString()}`
							: ""}
					</Text>
				</View>
			))}
			{pool.quotas.map((quota) => (
				<View key={`quota:${quota.accountId}`} style={styles.row}>
					<View style={styles.rowTop}>
						<Text style={styles.rowTitle} numberOfLines={1}>
							Quota · {quota.accountId}
						</Text>
						{quota.spent ? <Pill label="spent" tone="danger" /> : null}
					</View>
					<Text style={styles.rowDetail}>
						{quota.maxTokens === undefined
							? `${formatTokens(quota.tokens)} tokens`
							: `${formatTokens(quota.tokens)} / ${formatTokens(quota.maxTokens)} tokens`}
						{quota.maxRequests === undefined ? "" : ` · ${quota.requests} / ${quota.maxRequests} requests`}
						{` · resets ${new Date(quota.resetsAt).toLocaleTimeString()}`}
					</Text>
				</View>
			))}
			{pool.tokens.map((token) => (
				<View key={`token:${token.id}`} style={styles.row}>
					<View style={styles.rowTop}>
						<Text style={styles.rowTitle} numberOfLines={1}>
							Key · {token.id}
						</Text>
						{token.lastError === undefined ? (
							<Text style={styles.rowMeta}>
								{token.signedIn === true
									? "signed in"
									: `${token.refreshes} refresh${token.refreshes === 1 ? "" : "es"}`}
							</Text>
						) : (
							<Pill label="error" tone="danger" />
						)}
					</View>
					{token.lastError === undefined ? null : <Text style={styles.rowError}>{token.lastError}</Text>}
				</View>
			))}
		</>
	);
}

function Stat({ label, value }: { label: string; value: string }) {
	return (
		<View style={styles.stat}>
			<Text style={styles.statValue}>{value}</Text>
			<Text style={styles.statLabel}>{label}</Text>
		</View>
	);
}

function UsageSection({ usage }: { usage: GatewayUsageView }) {
	const totals = usage.totals;
	return (
		<>
			<View style={styles.chips}>
				<Stat label="attempts" value={String(totals.attempts)} />
				<Stat label="requests" value={String(totals.requests)} />
				<Stat label="failures" value={String(totals.failures)} />
				<Stat label="input" value={formatTokens(totals.inputTokens)} />
				<Stat label="output" value={formatTokens(totals.outputTokens)} />
				<Stat label="cache" value={formatTokens(totals.cacheReadTokens + totals.cacheWriteTokens)} />
				<Stat label="total tokens" value={formatTokens(totals.totalTokens)} />
			</View>
			{usage.entries.length === 0 ? (
				<Text style={styles.empty}>Nothing has gone through the gateway yet.</Text>
			) : (
				usage.entries.map((entry) => (
					<View key={`${entry.accountId}:${entry.model}`} style={styles.row}>
						<View style={styles.rowTop}>
							<Text style={styles.rowTitle} numberOfLines={1}>
								{entry.model}
							</Text>
							<Text style={styles.rowMeta}>{entry.accountId}</Text>
						</View>
						<Text style={styles.rowDetail}>
							{entry.requests} requests · {formatTokens(entry.totalTokens)} tokens · {entry.failures} failures
						</Text>
					</View>
				))
			)}
		</>
	);
}

/** A small read-only view of the gateway: health, the routing pool and what it spent. */
export function GatewayScreen({ onBack }: { onBack: () => void }) {
	const insets = useSafeAreaInsets();
	const gatewaySnapshot = useStore((state) => state.gatewaySnapshot);
	const [snapshot, setSnapshot] = useState<GatewaySnapshot | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | undefined>(undefined);
	const [tick, setTick] = useState(0);

	useEffect(() => {
		const controller = new AbortController();
		setLoading(true);
		setError(undefined);
		gatewaySnapshot(controller.signal).then(
			(next) => {
				if (controller.signal.aborted) return;
				setSnapshot(next);
				setLoading(false);
			},
			(cause: unknown) => {
				if (controller.signal.aborted) return;
				setError(messageOf(cause));
				setLoading(false);
			},
		);
		return () => controller.abort();
	}, [gatewaySnapshot, tick]);

	const ok = snapshot === undefined ? undefined : healthOk(snapshot.health);

	return (
		<Screen>
			<TopBar
				title="Gateway"
				onBack={onBack}
				backLabel="Settings"
				right={
					<Button
						label={loading ? "Loading…" : "Refresh"}
						variant="ghost"
						small
						disabled={loading}
						onPress={() => setTick((value) => value + 1)}
					/>
				}
			/>
			<ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}>
				{error === undefined ? null : <Banner tone="error" title="Could not read the gateway" text={error} />}
				{loading && snapshot === undefined ? (
					<View style={styles.loading}>
						<ActivityIndicator color={theme.accent} />
					</View>
				) : null}
				{snapshot === undefined ? null : (
					<>
						<View style={styles.section}>
							<SectionLabel>Health</SectionLabel>
							<View style={styles.card}>
								<View style={styles.healthRow}>
									{ok === undefined ? null : <Pill label={ok ? "ok" : "not ok"} tone={ok ? "success" : "danger"} />}
									<Text style={styles.caption}>
										{snapshot.healthError ??
											(snapshot.health === undefined ? "No answer." : "What the gateway reports about itself.")}
									</Text>
								</View>
								{snapshot.health === undefined ? null : (
									<Text style={styles.mono} selectable>
										{pretty(snapshot.health, 800)}
									</Text>
								)}
							</View>
						</View>
						<View style={styles.section}>
							<SectionLabel>Pool</SectionLabel>
							<View style={styles.card}>
								{snapshot.poolError !== undefined ? (
									<Text style={styles.rowError}>{snapshot.poolError}</Text>
								) : snapshot.pool === undefined ? (
									<Text style={styles.empty}>No pool to show.</Text>
								) : (
									<PoolSection pool={snapshot.pool} />
								)}
							</View>
						</View>
						<View style={styles.section}>
							<SectionLabel>Usage</SectionLabel>
							<View style={styles.card}>
								{snapshot.usageError !== undefined ? (
									<Text style={styles.rowError}>{snapshot.usageError}</Text>
								) : snapshot.usage === undefined ? (
									<Text style={styles.empty}>No usage to show.</Text>
								) : (
									<UsageSection usage={snapshot.usage} />
								)}
							</View>
						</View>
					</>
				)}
			</ScrollView>
		</Screen>
	);
}

const styles = StyleSheet.create({
	content: { paddingHorizontal: 16, paddingTop: 16, gap: 22 },
	loading: { paddingVertical: 30, alignItems: "center" },
	section: { gap: 8 },
	card: {
		backgroundColor: theme.surface,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 14,
		paddingHorizontal: 14,
		paddingVertical: 12,
		gap: 10,
	},
	healthRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
	caption: { color: theme.textDim, fontSize: 12, flexShrink: 1 },
	mono: { color: theme.textMuted, fontFamily: theme.mono, fontSize: 11.5, lineHeight: 17 },
	row: { gap: 3, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
	rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
	rowTitle: { color: theme.text, fontSize: 13.5, fontWeight: "600", flexShrink: 1 },
	rowMeta: { color: theme.textDim, fontSize: 12, flexShrink: 0 },
	rowDetail: { color: theme.textMuted, fontSize: 12, lineHeight: 17 },
	rowError: { color: theme.danger, fontSize: 12, lineHeight: 17 },
	empty: { color: theme.textDim, fontSize: 12.5 },
	chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
	stat: {
		minWidth: 88,
		flexGrow: 1,
		backgroundColor: theme.surfaceMuted,
		borderColor: theme.border,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 10,
		paddingHorizontal: 10,
		paddingVertical: 8,
		gap: 1,
	},
	statValue: { color: theme.text, fontSize: 15, fontWeight: "700" },
	statLabel: { color: theme.textDim, fontSize: 10.5, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
});
