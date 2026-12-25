import type { Thread } from "@shared/domain.ts"
import { copy } from "@/lib/copy"
import { useThreads } from "@/stores/threads"

const PLACEHOLDER_TITLE = /^thread-[0-9a-f]{5}$/

export function useThreadTitle(thread: Thread | undefined, untitled: string) {
  const isChat = useThreads(
    (state) => state.projects.find((project) => project.id === thread?.projectId)?.kind === "chats",
  )
  if (thread?.status === "draft" && PLACEHOLDER_TITLE.test(thread.title)) {
    return copy(isChat ? "new_chat" : "thread_draft_title")
  }
  return thread?.title || untitled
}
