import type { Project, Thread } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"

export function threadTitle(thread: Thread | undefined, project: Project | undefined) {
  if (project?.kind === "bot") return project.name
  if (thread?.status === "draft") return project?.kind === "chats" ? m.new_chat() : m.thread_draft_title()
  return thread?.title || m.mobile_notify_untitled()
}
