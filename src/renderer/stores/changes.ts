import { create } from "zustand"
import type { ChangesScope } from "../../shared/domain.ts"

export type DiffStyle = "unified" | "split"

const DIFF_STYLE_KEY = "hinacode.changesDiffStyle"
const AUTO_OPEN_FILES = 5
const AUTO_OPEN_LINES = 300

type OpenPaths = Readonly<Record<string, boolean>>

const NONE_DECIDED: OpenPaths = {}

const diffKey = (threadId: string, scope: ChangesScope) => `${threadId}\n${scope}`

export const opensByDefault = (files: number, changedLines: number) =>
  files <= AUTO_OPEN_FILES && changedLines <= AUTO_OPEN_LINES

interface ChangesState {
  readonly openPaths: Readonly<Record<string, OpenPaths>>
  readonly diffStyle: DiffStyle
  readonly revealRequest: { readonly threadId: string; readonly path: string } | null
  readonly setOpen: (threadId: string, scope: ChangesScope, paths: ReadonlyArray<string>, open: boolean) => void
  readonly openUndecided: (threadId: string, scope: ChangesScope, paths: ReadonlyArray<string>) => void
  readonly setDiffStyle: (diffStyle: DiffStyle) => void
  readonly reveal: (threadId: string, path: string) => void
  readonly clearRevealRequest: () => void
}

export const useChanges = create<ChangesState>()((set, get) => ({
  openPaths: {},
  diffStyle: localStorage.getItem(DIFF_STYLE_KEY) === "split" ? "split" : "unified",
  revealRequest: null,
  setOpen: (threadId, scope, paths, open) =>
    set(({ openPaths }) => {
      const key = diffKey(threadId, scope)
      return {
        openPaths: {
          ...openPaths,
          [key]: { ...openPaths[key], ...Object.fromEntries(paths.map((path) => [path, open])) },
        },
      }
    }),
  openUndecided: (threadId, scope, paths) => {
    const decided = selectOpenPaths(threadId, scope)(get())
    const undecided = paths.filter((path) => decided[path] === undefined)
    if (undecided.length > 0) get().setOpen(threadId, scope, undecided, true)
  },
  setDiffStyle: (diffStyle) => {
    localStorage.setItem(DIFF_STYLE_KEY, diffStyle)
    set({ diffStyle })
  },
  reveal: (threadId, path) => {
    get().setOpen(threadId, "worktree", [path], true)
    set({ revealRequest: { threadId, path } })
  },
  clearRevealRequest: () => set({ revealRequest: null }),
}))

export const selectOpenPaths = (threadId: string, scope: ChangesScope) => (state: Pick<ChangesState, "openPaths">) =>
  state.openPaths[diffKey(threadId, scope)] ?? NONE_DECIDED
