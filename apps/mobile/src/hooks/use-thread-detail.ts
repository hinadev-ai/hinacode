import { useAtomValue } from "@effect/atom-react"
import type { Thread, ThreadTodo } from "@shared/domain.ts"
import { currentStep } from "@shared/threadSteps.ts"
import { AsyncResult, Atom } from "effect/reactivity"
import { useThreadServer } from "@/hooks/use-server"
import type { ProjectThreadGroup } from "@/lib/project-threads"
import { closingLine, threadSteps } from "@/lib/thread-reads"

const noSteps: readonly ThreadTodo[] = []
const stepsUnread = Atom.make(AsyncResult.success(noSteps))
const lineUnread = Atom.make(AsyncResult.success(null))

export function useThreadDetail(thread: Thread, group: ProjectThreadGroup): string | null {
  const server = useThreadServer(thread.id)?.id ?? null
  const ended = group === "finished" || group === "review"
  const steps = useAtomValue(group === "working" ? threadSteps({ threadId: thread.id }, server) : stepsUnread)
  const line = useAtomValue(ended ? closingLine(thread.id, server, thread.turnEndedAt ?? thread.createdAt) : lineUnread)
  return currentStep(AsyncResult.getOrElse(steps, () => noSteps))?.text ?? AsyncResult.getOrElse(line, () => null)
}
