import { Option, Schema } from "effect"
import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import { debouncedStateStorage } from "../lib/threadStorage.ts"
import { windowRole } from "../lib/windowEntry.ts"

const STORAGE_KEY = "hinacode.projectPins"

export const Pin = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("file"), path: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("artifact"), key: Schema.String }),
])
export type Pin = typeof Pin.Type

const Pins = Schema.Record(Schema.String, Schema.Array(Pin))
type Pins = typeof Pins.Type

export const pinId = (pin: Pin) => (pin.kind === "file" ? `file:${pin.path}` : `artifact:${pin.key}`)

interface ProjectPinsState {
  readonly byProject: Pins
  readonly pin: (projectId: string, pins: ReadonlyArray<Pin>) => void
  readonly unpin: (projectId: string, pin: Pin) => void
}

const noPins: ReadonlyArray<Pin> = []

export const selectPins = (projectId: string) => (state: Pick<ProjectPinsState, "byProject">) =>
  state.byProject[projectId] ?? noPins

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const debounced =
  windowRole.kind === "pullRequest" || typeof window === "undefined" ? null : debouncedStateStorage(window.localStorage)

const decodePin = Schema.decodeUnknownOption(Pin)

export const storedPins = (value: unknown): Pins =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).map(([projectId, pins]) => [
          projectId,
          Array.isArray(pins) ? pins.flatMap((pin) => Option.toArray(decodePin(pin))) : [],
        ]),
      )
    : {}

export const useProjectPins = create<ProjectPinsState>()(
  persist(
    (set) => ({
      byProject: {},
      pin: (projectId, pins) =>
        set((state) => {
          const current = selectPins(projectId)(state)
          const known = new Set(current.map(pinId))
          const added = pins.filter((each) => !known.has(pinId(each)))
          return added.length === 0 ? state : { byProject: { ...state.byProject, [projectId]: [...current, ...added] } }
        }),
      unpin: (projectId, pin) =>
        set((state) => ({
          byProject: {
            ...state.byProject,
            [projectId]: selectPins(projectId)(state).filter((each) => pinId(each) !== pinId(pin)),
          },
        })),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => debounced ?? notStored),
      partialize: ({ byProject }) => ({ byProject }),
      merge: (persisted, current) => ({
        ...current,
        byProject: storedPins((persisted as { byProject?: unknown } | undefined)?.byProject),
      }),
    },
  ),
)

const Stored = Schema.fromJsonString(Schema.Struct({ state: Schema.Struct({ byProject: Pins }) }))
const decodeStored = Schema.decodeUnknownOption(Stored)

if (debounced !== null)
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key !== STORAGE_KEY) return
    const stored = decodeStored(newValue)
    if (Option.isNone(stored)) return
    const { byProject } = stored.value.state
    if (JSON.stringify(byProject) !== JSON.stringify(useProjectPins.getState().byProject))
      useProjectPins.setState({ byProject })
  })
