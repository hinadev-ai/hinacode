import { useShallow } from "zustand/react/shallow"
import type { Project } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { type Draft, hasContent, useDrafts } from "../stores/drafts.ts"
import { type ThreadsState, useThreads } from "../stores/threads.ts"
import { projectName } from "./projectName.ts"

export type Query = string

export const includes = (text: string, query: Query) => text.toLocaleLowerCase().includes(query)

const draftTitle = (draft: Draft) =>
  draft.text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? m.thread_draft_title()

export const useDraftTitles = (): Readonly<Record<string, string>> => {
  const draftThreads = useThreads((state) => state.drafts)
  return useDrafts(
    useShallow((state) =>
      Object.fromEntries(
        Object.keys(draftThreads).flatMap((threadId) => {
          const draft = state.byThreadId[threadId]
          return draft && hasContent(draft) ? [[threadId, draftTitle(draft)]] : []
        }),
      ),
    ),
  )
}

export const writtenDrafts = (
  threads: ThreadsState["drafts"],
  titles: Readonly<Record<string, string>>,
  projects: ReadonlyArray<Project>,
  query: Query,
) =>
  Object.values(threads)
    .flatMap((thread) => {
      const title = titles[thread.id]
      const project = projects.find((candidate) => candidate.id === thread.projectId)
      if (title === undefined || project === undefined) return []
      return includes(projectName(project), query) || includes(title, query) ? [{ thread, title }] : []
    })
    .toSorted((a, b) => b.thread.createdAt.localeCompare(a.thread.createdAt))

export function useWrittenDrafts(projects: ReadonlyArray<Project>, query: Query) {
  const titles = useDraftTitles()
  const threads = useThreads((state) => state.drafts)
  return writtenDrafts(threads, titles, projects, query)
}
