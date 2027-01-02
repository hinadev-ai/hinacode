import { routineIdOf, type Thread } from "./domain.ts"

const newestFirst = (a: Thread, b: Thread) => b.createdAt.localeCompare(a.createdAt)

export const routineRuns = (threads: ReadonlyArray<Thread>, routineId: string): ReadonlyArray<Thread> =>
  threads.filter((thread) => routineIdOf(thread) === routineId).sort(newestFirst)

export const earlierRunIds = (threads: ReadonlyArray<Thread>): ReadonlySet<string> => {
  const seen = new Set<string>()
  const earlier = new Set<string>()
  for (const thread of threads.filter(({ status }) => status !== "archived").sort(newestFirst)) {
    const routineId = routineIdOf(thread)
    if (routineId === null) continue
    if (seen.has(routineId)) earlier.add(thread.id)
    seen.add(routineId)
  }
  return earlier
}
