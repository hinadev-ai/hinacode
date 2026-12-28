import { outbox } from "../stores/outbox.ts"
import { callPromise } from "./rpc.ts"

export const stopThread = (threadId: string) =>
  Promise.all([outbox.hold(threadId), callPromise("threads.interrupt", { threadId })])
