import { isThreadBusy } from "@shared/domain.ts"
import { Effect } from "effect"
import { Atom } from "effect/reactivity"
import { request } from "@/lib/connection"
import { beforeFirstHandshake, familyOf, registry } from "@/lib/remote"
import { useThreads } from "@/stores/threads"

const isBusyNow = (threadId: string) => {
  const thread = useThreads.getState().byId[threadId]
  return thread !== undefined && isThreadBusy(thread.status)
}

const threadBusy = familyOf((threadId: string) =>
  Atom.readable((get) => {
    get.addFinalizer(useThreads.subscribe(() => get.setSelf(isBusyNow(threadId))))
    return isBusyNow(threadId)
  }),
)

export const changesRead = familyOf((threadId: string) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    if (get(threadBusy(threadId))) return Effect.never
    return Effect.all({
      worktree: request("threads.changes", { threadId, scope: "worktree" }),
      turn: request("threads.changes", { threadId, scope: "turn" }),
    })
  }),
)

export const refreshChanges = (threadId: string) => registry.refresh(changesRead(threadId))
