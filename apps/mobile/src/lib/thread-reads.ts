import { changesSteps } from "@shared/threadSteps.ts"
import { Effect } from "effect"
import { Atom } from "effect/reactivity"
import { request } from "./connection"
import { beforeFirstHandshake, familyOf, rpcFamily } from "./remote"

export const threadSteps = rpcFamily("threads.todos", {
  refreshOn: (event, { threadId }) => changesSteps(threadId, event),
})

export const closingLine = familyOf((threadId: string, server: string | null, _turnEndedAt: string) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    return request("threads.closingLine", { threadId }, server === null ? undefined : { server })
  }).pipe(Atom.setIdleTTL("10 minutes")),
)
