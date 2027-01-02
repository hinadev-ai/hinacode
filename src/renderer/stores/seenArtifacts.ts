import { Option, Schema } from "effect"
import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import type { Artifact } from "../../shared/artifact.ts"
import { debouncedStateStorage } from "../lib/threadStorage.ts"
import { windowRole } from "../lib/windowEntry.ts"

const STORAGE_KEY = "hinacode.seenArtifacts"

interface SeenArtifactsState {
  readonly since: string
  readonly versions: Readonly<Record<string, number>>
  readonly see: (artifact: Pick<Artifact, "id" | "version">) => void
}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const debounced =
  windowRole.kind === "pullRequest" || typeof window === "undefined" ? null : debouncedStateStorage(window.localStorage)
const storage = debounced ?? notStored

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
      name: STORAGE_KEY,
      storage: createJSONStorage(() => storage),
      partialize: ({ since, versions }) => ({ since, versions }),
    },
  ),
)

useSeenArtifacts.setState((state) => ({ since: state.since }))
debounced?.flush()

const Stored = Schema.fromJsonString(
  Schema.Struct({
    state: Schema.Struct({ since: Schema.String, versions: Schema.Record(Schema.String, Schema.Number) }),
  }),
)
const decodeStored = Schema.decodeUnknownOption(Stored)

if (debounced !== null)
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key !== STORAGE_KEY) return
    const stored = decodeStored(newValue)
    if (Option.isNone(stored)) return
    const theirs = stored.value.state
    const own = useSeenArtifacts.getState()
    const ids = [...new Set([...Object.keys(own.versions), ...Object.keys(theirs.versions)])]
    if (own.since === theirs.since && ids.every((id) => own.versions[id] === theirs.versions[id])) return
    useSeenArtifacts.setState({
      since: theirs.since < own.since ? theirs.since : own.since,
      versions: Object.fromEntries(ids.map((id) => [id, Math.max(own.versions[id] ?? 0, theirs.versions[id] ?? 0)])),
    })
  })

export const isNewArtifact = (
  { id, version, updatedAt }: Pick<Artifact, "id" | "version" | "updatedAt">,
  { since, versions }: Pick<SeenArtifactsState, "since" | "versions">,
) => {
  const seen = versions[id]
  return seen === undefined ? updatedAt > since : version > seen
}
