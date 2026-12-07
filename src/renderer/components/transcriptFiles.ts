import { use } from "react"
import type { FileLink } from "../lib/fileLinks.ts"
import { ThreadFolder } from "../lib/threadRoot.ts"
import { useThreads } from "../stores/threads.ts"
import { MentionThread } from "./MentionThread.ts"
import { openFileTab } from "./sidePanel/surfaces.ts"

export const useTranscriptFiles = () => {
  const folder = use(ThreadFolder)
  const messageThreadId = use(MentionThread)
  const threadId = useThreads((state) =>
    messageThreadId === null ? null : (state.byId[messageThreadId]?.sideOf ?? messageThreadId),
  )
  if (folder === null || threadId === null) return null
  return {
    folder,
    open: (file: FileLink) =>
      openFileTab(threadId, { root: folder, path: file.path, line: file.line ?? undefined, mode: "kept" }),
  }
}
