import { create } from "zustand"
import { windowRole } from "../lib/windowEntry.ts"
import { useThreads } from "./threads.ts"

interface ThreadWindowsState {
  readonly threadIds: ReadonlySet<string>
  readonly replace: (threadIds: ReadonlyArray<string>) => ReadonlyArray<string>
}

export const useThreadWindows = create<ThreadWindowsState>()((set, get) => ({
  threadIds: new Set(),
  replace: (threadIds) => {
    const next = new Set(threadIds)
    const returned = [...get().threadIds].filter((threadId) => !next.has(threadId))
    set({ threadIds: next })
    return returned
  },
}))

export const parentOf = (threadId: string) =>
  Object.values(useThreads.getState().sidechats).find((sidechat) => sidechat.id === threadId)?.sideOf ?? threadId

export const ownsThread = (threadId: string) => {
  switch (windowRole.kind) {
    case "main":
      return !useThreadWindows.getState().threadIds.has(parentOf(threadId))
    case "thread":
      return windowRole.threadId === parentOf(threadId)
    case "pullRequest":
      return false
  }
}
