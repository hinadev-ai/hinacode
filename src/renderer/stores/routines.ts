import { create } from "zustand"
import { useUi } from "./ui.ts"

interface RoutinesState {
  readonly selected: Readonly<Record<string, string | null>>
  readonly select: (threadId: string, id: string | null) => void
}

export const useRoutines = create<RoutinesState>()((set) => ({
  selected: {},
  select: (threadId, id) => set((state) => ({ selected: { ...state.selected, [threadId]: id } })),
}))

export const openRoutine = (threadId: string, id: string | null) => {
  useRoutines.getState().select(threadId, id)
  useUi.getState().showView(threadId, "routines")
}
