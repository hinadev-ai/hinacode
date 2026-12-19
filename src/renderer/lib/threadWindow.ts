import { finishDictation } from "../stores/dictation.ts"
import { flushDrafts } from "../stores/drafts.ts"
import { useThreads } from "../stores/threads.ts"
import { callPromise } from "./rpc.ts"
import { inBrowser } from "./runtime.ts"
import { windowRole } from "./windowEntry.ts"

export const canOpenThreadWindow = () => windowRole.kind === "main" && !inBrowser()

export const openThreadWindow = async (threadId: string) => {
  if (!canOpenThreadWindow() || useThreads.getState().byId[threadId] === undefined) return
  await finishDictation()
  flushDrafts()
  await callPromise("windows.openThread", { threadId })
}
