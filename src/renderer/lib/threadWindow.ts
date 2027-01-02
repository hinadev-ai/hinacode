import { finishDictation, useDictation } from "../stores/dictation.ts"
import type { Thread } from "../../shared/domain.ts"
import { flushDrafts } from "../stores/drafts.ts"
import { useThreads } from "../stores/threads.ts"
import { callPromise } from "./rpc.ts"
import { inBrowser } from "./runtime.ts"
import { windowRole } from "./windowEntry.ts"

export const canOpenThreadWindow = () => windowRole.kind === "main" && !inBrowser()

export const hasWindowStatus = ({ status }: Thread) => status !== "draft" && status !== "archived"

export const opensInWindow = (thread: Thread) => canOpenThreadWindow() && hasWindowStatus(thread)

export const openThreadWindow = async (threadId: string) => {
  const thread = useThreads.getState().byId[threadId]
  if (thread === undefined || !opensInWindow(thread)) return
  if (useDictation.getState().current?.threadId === threadId) await finishDictation()
  flushDrafts()
  await callPromise("windows.openThread", { threadId })
}
