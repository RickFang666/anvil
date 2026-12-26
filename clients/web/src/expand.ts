import { create } from "zustand";

interface ExpandState {
	/** Which rows are open, by id. Kept outside the rows so a row that scrolls out of view stays open. */
	open: Record<string, boolean>;
	set(id: string, value: boolean): void;
	toggle(id: string): void;
}

export const useExpand = create<ExpandState>((set) => ({
	open: {},
	set: (id, value) => set((state) => ({ open: { ...state.open, [id]: value } })),
	toggle: (id) => set((state) => ({ open: { ...state.open, [id]: state.open[id] !== true } })),
}));
