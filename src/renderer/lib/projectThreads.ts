import { useAtomValue } from "@effect/atom-react"
import { useShallow } from "zustand/react/shallow"
import { type ProjectGroup, projectGroup, pullRequestAttention, type RowState } from "../../shared/threadStatus.ts"
import { selectThreadsStartedByBot, useThreads } from "../stores/threads.ts"
import { threadPullRequestsAtom } from "./rpc.ts"
import { usePullRequestLookups, useThreadRowStates } from "./threadRowStates.ts"

export function useProjectThreads(projectId: string) {
  const threads = useThreads(useShallow(selectThreadsStartedByBot(projectId)))
  const statuses = useAtomValue(threadPullRequestsAtom(usePullRequestLookups(threads)))
  const rows = useThreadRowStates(threads).map((row, index) => {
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
  return (group: ProjectGroup) => rows.filter((row) => row.group === group)
}
