import { isThreadBusy } from "@shared/domain.ts"
import { changesSteps } from "@shared/threadSteps.ts"
import { Effect, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useThreads } from "@/stores/threads"
import { onEvent, request } from "./connection"
import { beforeFirstHandshake, familyOf } from "./remote"

const STEPS_INTERVAL_MS = 10_000

const isBusy = (threadId: string) => {
  const thread = useThreads.getState().byId[threadId]
  return thread !== undefined && isThreadBusy(thread.status)
}

// FIXME: a machine sends a thread's tool calls only to a phone that has it open, so a running thread is read again on a timer.
export const threadSteps = familyOf((threadId: string, server: string | null) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    const timer = setInterval(() => {
      const answered = Option.exists(
        get.self<AsyncResult.AsyncResult<unknown, unknown>>(),
        (last) => AsyncResult.isSuccess(last) && !last.waiting,
      )
      if (answered && isBusy(threadId)) get.refreshSelf()
    }, STEPS_INTERVAL_MS)
    get.addFinalizer(() => clearInterval(timer))
    get.addFinalizer(
      onEvent((event) => {
        if (changesSteps(threadId, event) || (event.type === "thread.updated" && event.thread.id === threadId))
          get.refreshSelf()
      }),
    )
    return request("threads.todos", { threadId }, server === null ? undefined : { server })
  }),
)

export const closingLine = familyOf((threadId: string, server: string | null, _turnEndedAt: string) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    return request("threads.closingLine", { threadId }, server === null ? undefined : { server })
  }).pipe(Atom.setIdleTTL("10 minutes")),
)
