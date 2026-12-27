import { useAtomValue } from "@effect/atom-react"
import { useShallow } from "zustand/react/shallow"
import type { Thread } from "../../shared/domain.ts"
import { type ProjectGroup, projectGroup, pullRequestAttention, type RowState } from "../../shared/threadStatus.ts"
import { selectThreadsStartedByBot, useThreads } from "../stores/threads.ts"
import { threadPullRequestsAtom } from "./rpc.ts"
import { usePullRequestLookups, useThreadRowStates } from "./threadRowStates.ts"

export function useThreadGroups(threads: ReadonlyArray<Thread>) {
  const statuses = useAtomValue(threadPullRequestsAtom(usePullRequestLookups(threads)))
  return useThreadRowStates(threads).map((row, index) => {
    const pullRequests = statuses[index] ?? []
    const attention = pullRequestAttention(pullRequests)
    const cause: RowState = row.state === "unseen_completed" && attention !== undefined ? `pr_${attention}` : row.state
    return {
      ...row,
      pullRequests,
      attention,
      cause,
      group: projectGroup(row.state, row.thread.settledAt, pullRequests),
    }
  })
}

export function useProjectThreads(projectId: string) {
  const rows = useThreadGroups(useThreads(useShallow(selectThreadsStartedByBot(projectId))))
  return (group: ProjectGroup) => rows.filter((row) => row.group === group)
}
