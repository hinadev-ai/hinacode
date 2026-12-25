import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import type { Thread } from "../../shared/domain.ts"
import { rowState } from "../../shared/threadStatus.ts"
import { useBackgroundTasks } from "../stores/backgroundTasks.ts"
import { usePullRequests } from "../stores/pullRequests.ts"
import { useSending } from "../stores/sending.ts"
import { useUnseen } from "../stores/unseen.ts"
import { environmentOf } from "./environments.ts"
import { projectsAtom, pullRequestAttentionsAtom } from "./rpc.ts"

export function usePullRequestLookups(threads: ReadonlyArray<Thread>) {
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => [])
  const links = usePullRequests((state) => state.byThreadId)
  return threads.map((thread) => {
    const project = projects.find((candidate) => candidate.id === thread.projectId)
    return [environmentOf(project), (links[thread.id] ?? []).map((link) => link.url)] as const
  })
}

export function useThreadRowStates(threads: ReadonlyArray<Thread>) {
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const sending = useSending((state) => state.threadIds)
  const attentions = useAtomValue(pullRequestAttentionsAtom(usePullRequestLookups(threads)))
  return threads.map((thread, index) => ({
    thread,
    state: rowState(
      thread.status,
      (background[thread.id]?.length ?? 0) > 0 || sending.has(thread.id),
      unseen[thread.id],
      attentions[index],
    ),
  }))
}
