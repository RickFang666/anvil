import type { ModelList, ServerState } from "@anvil-agent/client-api";
import type { ChoiceOption } from "./components/ChoiceSheet.tsx";
import { joinParts } from "./format.ts";

/** The models a run may name: the current one, then what the server lists. */
export function modelOptions(models: ModelList | undefined, current: string | undefined): ChoiceOption[] {
	const listed = models?.models ?? [];
	const ids = [...new Set([...(current === undefined ? [] : [current]), ...listed.map((choice) => choice.id)])];
	return ids.map((id) => {
		const choice = listed.find((entry) => entry.id === id);
		const provider =
			choice !== undefined && choice.provider !== "" && choice.provider !== "configured" ? choice.provider : undefined;
		const detail = joinParts(
			provider,
			id === models?.default ? "default" : undefined,
			models !== undefined && choice === undefined ? "not listed by the server" : undefined,
		);
		return { value: id, label: id, ...(detail === undefined ? {} : { detail }) };
	});
}

/** The permission modes a run may start with. */
export function permissionOptions(server: ServerState | undefined, current: string | undefined): ChoiceOption[] {
	const modes = [...new Set([...(current === undefined ? [] : [current]), ...(server?.permissionModes ?? [])])];
	return modes.map((mode) => ({ value: mode, label: mode }));
}
