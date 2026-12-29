import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import type { UpdatableProviderId } from "../../shared/agent.ts"
import { debouncedStateStorage } from "../lib/threadStorage.ts"

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const storage: StateStorage = typeof window !== "undefined" ? debouncedStateStorage(window.localStorage) : notStored

interface DismissedUpdatesState {
  readonly byProvider: Readonly<Partial<Record<UpdatableProviderId, string>>>
  readonly dismiss: (provider: UpdatableProviderId, version: string) => void
}

export const useDismissedUpdates = create<DismissedUpdatesState>()(
  persist(
    (set) => ({
      byProvider: {},
      dismiss: (provider, version) => set((state) => ({ byProvider: { ...state.byProvider, [provider]: version } })),
    }),
    {
      name: "hinacode.dismissedUpdates",
      storage: createJSONStorage(() => storage),
      partialize: (state) => ({ byProvider: state.byProvider }),
    },
  ),
)
