import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import type { Artifact } from "../../shared/artifact.ts"
import { debouncedStateStorage } from "../lib/threadStorage.ts"
import { windowRole } from "../lib/windowEntry.ts"

interface SeenArtifactsState {
  readonly since: string
  readonly versions: Readonly<Record<string, number>>
  readonly see: (artifact: Pick<Artifact, "id" | "version">) => void
}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const storage =
  windowRole.kind === "pullRequest" || typeof window === "undefined"
    ? notStored
    : debouncedStateStorage(window.localStorage)

export const useSeenArtifacts = create<SeenArtifactsState>()(
  persist(
    (set, get) => ({
      since: new Date().toISOString(),
      versions: {},
      see: ({ id, version }) => {
        if ((get().versions[id] ?? 0) >= version) return
        set((state) => ({ versions: { ...state.versions, [id]: version } }))
      },
    }),
    {
      name: "hinacode.seenArtifacts",
      storage: createJSONStorage(() => storage),
      partialize: ({ since, versions }) => ({ since, versions }),
    },
  ),
)

useSeenArtifacts.setState((state) => ({ since: state.since }))

export const isNewArtifact = (
  { id, version, updatedAt }: Pick<Artifact, "id" | "version" | "updatedAt">,
  { since, versions }: Pick<SeenArtifactsState, "since" | "versions">,
) => {
  const seen = versions[id]
  return seen === undefined ? updatedAt > since : version > seen
}
