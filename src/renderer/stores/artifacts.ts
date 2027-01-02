import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import { storedThreadEntry, threadPartitionedStorage } from "../lib/threadStorage.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { useProjectPanels } from "./projectPanels.ts"
import { ownsThread } from "./threadWindows.ts"
import { useUi } from "./ui.ts"

interface ArtifactsState {
  readonly selected: Readonly<Record<string, string>>
  readonly select: (threadId: string, id: string | null) => void
}

const STORAGE_KEY = "hinacode.selectedArtifacts"

const storedSelection = (value: unknown): Record<string, string> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      )
    : {}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

export const useArtifacts = create<ArtifactsState>()(
  persist(
    (set) => ({
      selected: {},
      select: (threadId, id) =>
        set((state) => {
          const { [threadId]: _previous, ...others } = state.selected
          return { selected: id === null ? others : { ...others, [threadId]: id } }
        }),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() =>
        windowRole.kind === "pullRequest" ? notStored : threadPartitionedStorage(localStorage, "selected", ownsThread),
      ),
      partialize: (state) => ({ selected: state.selected }),
      merge: (persisted, current) => ({
        ...current,
        selected: storedSelection((persisted as { selected?: unknown } | undefined)?.selected),
      }),
    },
  ),
)

export const reloadThreadArtifact = (threadId: string) => {
  const stored = storedThreadEntry(localStorage, STORAGE_KEY, "selected", threadId)
  useArtifacts.getState().select(threadId, typeof stored === "string" ? stored : null)
}

export const openArtifact = (threadId: string, id: string | null, owner: string | null = threadId) => {
  const { hostId, floating, float, switchFloating } = useProjectPanels.getState()
  if (floating !== null && id === null) return
  if (hostId === null || id === null || windowRole.kind !== "main") return showArtifact(threadId, id)
  if (floating === null) float({ artifactId: id, threadId: owner })
  else switchFloating(id)
}

export const revealArtifact = (threadId: string, id: string) => {
  const { floating, switchFloating } = useProjectPanels.getState()
  if (floating === null) return showArtifact(threadId, id)
  useArtifacts.getState().select(threadId, id)
  if (floating.threadId === threadId) switchFloating(id)
}

const showArtifact = (threadId: string, id: string | null) => {
  useArtifacts.getState().select(threadId, id)
  useUi.getState().showView(threadId, "artifacts")
}
