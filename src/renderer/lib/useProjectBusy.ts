import { useThreads } from "../stores/threads.ts"

export const useProjectBusy = (projectId: string) =>
  useThreads((state) =>
    Object.values(state.byId).some(
      (thread) =>
        thread.projectId === projectId && (thread.status === "running" || thread.status === "awaiting_approval"),
    ),
  )
