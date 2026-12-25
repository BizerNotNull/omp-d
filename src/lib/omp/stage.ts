import { create } from "zustand";

export const MAX_STAGE_PANES = 3;

/** Pane runtime ids shown beside the focused session. Empty means single-pane mode. */
export interface StageState {
  panes: number[];
  /** Adds a companion pane beside the focused runtime; focusing an existing pane is a no-op. */
  showBeside: (activeId: number, id: number) => boolean;
  /** Keeps the focused pane slot and changes which runtime it displays. */
  replaceActive: (activeId: number, id: number) => void;
  /** Removes a pane; one remaining pane returns to single-pane mode. */
  drop: (id: number) => void;
  reset: () => void;
}

export function stageCanAdd(panes: number[], id?: number): boolean {
  return panes.length < MAX_STAGE_PANES || (id !== undefined && panes.includes(id));
}

export const useStageStore = create<StageState>()((set, get) => ({
  panes: [],
  showBeside: (activeId, id) => {
    const state = get();
    if (state.panes.includes(id)) return true;
    const base = state.panes.length ? state.panes : activeId ? [activeId] : [];
    if (base.includes(id) || base.length >= MAX_STAGE_PANES) return false;
    set({ panes: [...base, id] });
    return true;
  },
  replaceActive: (activeId, id) => {
    set((state) => {
      if (!state.panes.length || state.panes.includes(id)) return state;
      const index = state.panes.indexOf(activeId);
      const panes = index >= 0
        ? state.panes.map((pane, at) => (at === index ? id : pane))
        : [...state.panes.slice(0, -1), id];
      return { panes };
    });
  },
  drop: (id) => {
    set((state) => {
      if (!state.panes.includes(id)) return state;
      const panes = state.panes.filter((pane) => pane !== id);
      return { panes: panes.length > 1 ? panes : [] };
    });
  },
  reset: () => set({ panes: [] }),
}));