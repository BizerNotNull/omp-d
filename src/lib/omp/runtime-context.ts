import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { useAppStore, type AppState, type RuntimeStore } from "./store";

export const RuntimeStoreContext = createContext<RuntimeStore | undefined>(undefined);
export const PaneActiveContext = createContext(true);

/** Reads from the nearest stage pane runtime, falling back to the selected runtime outside panes. */
export function useRuntimeStore<T>(selector: (state: AppState) => T): T {
  const store = useContext(RuntimeStoreContext);
  return useStore(store ?? useAppStore, selector);
}

/** True for the focused pane, or for the single transcript outside split view. */
export function usePaneActive(): boolean {
  return useContext(PaneActiveContext);
}