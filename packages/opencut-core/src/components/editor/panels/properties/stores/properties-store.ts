import { create } from "zustand";

interface PropertiesState {
  assetsOpenRequest: number;
  requestAssets: () => void;
  openRequest: number;
  requestOpen: () => void;
  activeTabPerType: Record<string, string>;
  setActiveTab: (args: { elementType: string; tabId: string }) => void;
  isTransformScaleLocked: boolean;
  setTransformScaleLocked: (args: { locked: boolean }) => void;
}

export const usePropertiesStore = create<PropertiesState>()((set) => ({
  assetsOpenRequest: 0,
  requestAssets: () => set((state) => ({ assetsOpenRequest: state.assetsOpenRequest + 1 })),
  openRequest: 0,
  requestOpen: () => set((state) => ({ openRequest: state.openRequest + 1 })),
  activeTabPerType: {},
  setActiveTab: ({ elementType, tabId }) =>
    set((state) => ({
      activeTabPerType: { ...state.activeTabPerType, [elementType]: tabId },
    })),
  isTransformScaleLocked: false,
  setTransformScaleLocked: ({ locked }) => set({ isTransformScaleLocked: locked }),
}));
