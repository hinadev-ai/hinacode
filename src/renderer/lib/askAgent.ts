import { useDrafts } from "../stores/drafts.ts"
import { useUi } from "../stores/ui.ts"
import { revealFloatingThread } from "./shownThreads.ts"

export const askAgent = (threadId: string, prompt: string) => {
  const { byThreadId, setText } = useDrafts.getState()
  const draft = byThreadId[threadId]?.text ?? ""
  setText(threadId, draft.trim() === "" ? prompt : `${draft.trimEnd()}\n\n${prompt}`)
  if (revealFloatingThread(threadId)) useUi.getState().focusThread(threadId)
}
