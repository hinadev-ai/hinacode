import { authorThreadIdOf, type Thread } from "./domain.ts"

export const startingProjectId = (
  thread: Pick<Thread, "projectId" | "ownerProjectId" | "createdBy">,
  projectIdOf: (threadId: string) => string | undefined,
): string | null => {
  const authorId = thread.ownerProjectId === undefined ? authorThreadIdOf(thread) : null
  const starter = authorId === null ? thread.ownerProjectId : projectIdOf(authorId)
  return starter === undefined || starter === thread.projectId ? null : starter
}
