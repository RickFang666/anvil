import { useState } from "react";
import { client } from "../client.ts";
import { messageOf, pretty, useLoad } from "../hooks.ts";
import { Banner, Button, Code, Loaded, Panel } from "../ui.tsx";

export function GatewayScreen() {
	const [error, setError] = useState<string | undefined>(undefined);
	const health = useLoad((signal) => client.gatewayHealth(signal), "gateway-health");
	const models = useLoad((signal) => client.gatewayModels(signal), "gateway-models");
	const usage = useLoad((signal) => client.gatewayUsage(signal), "gateway-usage");
	const pool = useLoad((signal) => client.gatewayPool(signal), "gateway-pool");

	const refresh = async (id?: string): Promise<void> => {
		setError(undefined);
		try {
			await client.refreshPool(id);
			pool.reload();
		} catch (cause) {
			setError(messageOf(cause));
		}
	};

	const reload = (): void => {
		health.reload();
		models.reload();
		usage.reload();
		pool.reload();
	};

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				<p className="text-xs text-zinc-500">What the model gateway answers with.</p>
				<div className="flex gap-2">
					<Button onClick={reload}>Refresh</Button>
					<Button onClick={() => void refresh()}>Refresh every key</Button>
				</div>
			</div>
			{error === undefined ? null : <Banner>{error}</Banner>}

			<div className="grid gap-3 lg:grid-cols-2">
				<Panel title="Health">
					<Loaded state={health}>{(value) => <Code className="max-h-64">{pretty(value)}</Code>}</Loaded>
				</Panel>
				<Panel title="Models">
					<Loaded state={models}>{(value) => <Code className="max-h-64">{pretty(value)}</Code>}</Loaded>
				</Panel>
				<Panel title="Usage">
					<Loaded state={usage}>{(value) => <Code className="max-h-64">{pretty(value)}</Code>}</Loaded>
				</Panel>
				<Panel title="Pool">
					<Loaded state={pool}>{(value) => <Code className="max-h-64">{pretty(value)}</Code>}</Loaded>
				</Panel>
			</div>
		</div>
	);
}
