import type { Thread } from "@shared/domain.ts"
import { useActiveSignal, useThreadsActive } from "@/hooks/use-active"
import { projectOfThread } from "@/lib/project-threads"

export const useProjectOfThread = (thread: Thread) =>
  useThreadsActive((state) => projectOfThread(thread, state.projects, (id) => state.byId[id]), useActiveSignal())
